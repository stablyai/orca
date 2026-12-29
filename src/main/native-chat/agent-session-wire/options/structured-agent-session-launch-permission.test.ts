import { describe, expect, it, vi } from 'vitest'
import type { AgentSessionModelCatalogResult } from '#shared/agent-session/agent-session-wire'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '#shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import type { AgentSessionOptionsReplacement } from '#shared/agent-session/options/protocol/agent-session-options-replacement'
import { acpStructuredAgentDefinition } from '../../../acp/session/acp-structured-agent-definitions'
import { COPILOT_LAUNCH_SPEC } from '../../../copilot/copilot-acp-launch-spec'
import {
  type AtRestAgentSessionOptionsReplacement,
  replaceAgentSessionRecordOptions,
  replaceAtRestAgentSessionOptionsBatch
} from '../../../runtime/agent-session/records/agent-session-record-options'
import { NO_STRUCTURED_AGENTS } from '../providers/testing/structured-agent-session-adapter-router.test-fixture'
import { applyStructuredAgentSessionLaunchOptionsBatch } from './structured-agent-session-launch-options'
import {
  structuredAgentSessionImmediatePermission,
  structuredAgentSessionLaunchPermission
} from './structured-agent-session-launch-permission'

// A bot's look ('look-1') and its tidy-up ('tidy-up-1') are its read-only runs.
const deps = {
  agents: NO_STRUCTURED_AGENTS,
  isReadOnlySession: (id: string) => id === 'look-1' || id === 'tidy-up-1'
}

it('reads the ask a tool-free run launches with, not its chat’s full access (#51965)', async () => {
  const record = { sessionId: 'tidy-up-1', provider: 'claude', permissionMode: 'full-access' }
  await expect(structuredAgentSessionLaunchPermission(deps, record)).resolves.toBe('ask')
  expect(structuredAgentSessionImmediatePermission(deps, record)).toBe('ask')
})

it.each(['auto', 'full-access', 'own'] as const)(
  'runs a Codex look-around’s turns asking, not its bot’s %s, so Orca’s allow-list answers its approvals',
  async (permissionMode) => {
    const record = { sessionId: 'look-1', provider: 'codex', permissionMode }
    await expect(structuredAgentSessionLaunchPermission(deps, record)).resolves.toBe('ask')
    expect(structuredAgentSessionImmediatePermission(deps, record)).toBe('ask')
  }
)

it.each([
  ['claude', 'full-access'],
  ['codex', 'auto'],
  ['codex', 'full-access']
] as const)('keeps an ordinary %s chat’s %s', async (provider, permissionMode) => {
  const record = { sessionId: 'chat-1', provider, permissionMode }
  await expect(structuredAgentSessionLaunchPermission(deps, record)).resolves.toBe(permissionMode)
  expect(structuredAgentSessionImmediatePermission(deps, record)).toBe(permissionMode)
})

describe('clearing a pinned bot model on agents without verified clear defaults', () => {
  const acpDefinition = acpStructuredAgentDefinition(COPILOT_LAUNCH_SPEC)
  const savedCatalog: AgentSessionModelCatalogResult = {
    origin: 'probe',
    fetchedAt: 1,
    models: [
      { id: 'old', label: 'Previous name', isDefault: false, efforts: [] },
      { id: 'new', label: 'Default new', isDefault: true, efforts: [] }
    ]
  }

  function launchOptionsHarness(provider: string, initialOptions: Record<string, string>) {
    const atRestLease = agentSessionLeaseFixture({
      sessionId: 'chat-1',
      claimStatus: 'released',
      ownerProcess: null
    })
    const liveLease = agentSessionLeaseFixture({ sessionId: 'live' })
    const baseRecord: AgentSessionRecord = {
      ...agentSessionRecordFixture(atRestLease),
      provider,
      launchDirectory: '/project',
      options: initialOptions
    }
    const records = new Map<string, AgentSessionRecord>([
      ['chat-1', baseRecord],
      ['live', { ...baseRecord, sessionId: 'live', lease: liveLease }]
    ])
    const prepareSaved = vi.fn(async () => savedCatalog)
    const read = vi.fn(async () => savedCatalog)
    const context = {
      deps: {
        store: {
          deletedChats: { hasSession: () => false },
          isSessionUnreadable: () => false,
          getConversation: (id: string) => records.get(id),
          getRecord: (id: string) => records.get(id) ?? null,
          replaceSessionOptions: async (patch: AgentSessionOptionsReplacement) => {
            const next = replaceAgentSessionRecordOptions(records.get(patch.sessionId)!, patch)
            records.set(patch.sessionId, next)
            return next
          },
          replaceAtRestOptions: async (batch: AtRestAgentSessionOptionsReplacement[]) =>
            replaceAtRestAgentSessionOptionsBatch(records, batch)
        },
        adapter: {},
        agents: { definition: () => acpDefinition },
        logger: { warn: () => {}, error: () => {} },
        modelCatalog: { prepareSaved, read }
      },
      sessions: new Map(),
      startFlights: new Map(),
      serialize: <T>(_id: string, fn: () => Promise<T>) => fn(),
      now: () => 42,
      publishRecordNotes: () => {}
    }
    type Host = Parameters<typeof applyStructuredAgentSessionLaunchOptionsBatch>[0]
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal host context for launch-options sync.
    const host = context as unknown as Host
    const applyEdit = (options: Record<string, string>) =>
      applyStructuredAgentSessionLaunchOptionsBatch(host, [...records.keys()], {
        provider,
        editedKeys: ['model'],
        options,
        previousOptions: initialOptions,
        changedBy: { at: 42, via: 'settings' }
      })
    return { records, applyEdit, prepareSaved, read }
  }

  it.each(['copilot', 'opencode', 'opencode2', 'cursor'])(
    'keeps the running model without a catalog read or switch notice on clear for %s, while honoring an explicit effort or model pick',
    async (provider) => {
      const clearCases: {
        initial: Record<string, string>
        next: Record<string, string>
        expected: Record<string, string>
      }[] = [
        {
          initial: { model: 'old', effort: 'low' },
          next: {},
          expected: { model: 'old', effort: 'low' }
        },
        {
          initial: { model: 'old', effort: 'low' },
          next: { effort: 'high' },
          expected: { model: 'old', effort: 'high' }
        },
        {
          initial: { model: 'old' },
          next: { effort: 'high' },
          expected: { model: 'old', effort: 'high' }
        }
      ]
      for (const { initial, next, expected } of clearCases) {
        const { records, applyEdit, prepareSaved, read } = launchOptionsHarness(provider, initial)
        await applyEdit(next)
        for (const record of records.values()) {
          expect.soft(record.options).toEqual(expected)
          expect.soft(record.pendingModelChange).toBeUndefined()
        }
        expect.soft(prepareSaved).not.toHaveBeenCalled()
        expect.soft(read).not.toHaveBeenCalled()
      }

      const picked = launchOptionsHarness(provider, { model: 'old', effort: 'low' })
      await picked.applyEdit({ model: 'new' })
      for (const record of picked.records.values()) {
        expect.soft(record.options).toEqual({ model: 'new' })
        expect.soft(record.pendingModelChange).toMatchObject({
          fromModel: 'old',
          toModel: 'new',
          fromModelLabel: 'Previous name',
          toModelLabel: 'Default new'
        })
      }
    }
  )
})
