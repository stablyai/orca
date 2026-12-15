// Agent Session History for a WSL host relayed through a paired Windows machine failed with
// "Unknown environment: relayed-wsl:…": the list resolved the host's relayed id against this
// client's own store, which only holds the paired machine. Only that machine's relay reaches the
// host, naming it in `executionHost`; the host's rows pin the machine's pairing.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY } from '../../../shared/remote-runtime/relay/mobile-desktop-relay-contract'
import { toRelayedWslHostEnvironmentId } from '../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import type { RelayedWslHostView } from '../../../shared/remote-runtime/relay/relayed-wsl-host-view'
import { toRuntimeExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { AiVaultListArgs } from '../../../shared/ai-vault/contracts/ai-vault-types'
import type { AiVaultPrepareSessionResumeRequest } from '../../../shared/ai-vault/resume/ai-vault-resume-preparation'
import type { RuntimeAiVaultScanOptions } from '../../ai-vault/runtime-hosts/ai-vault-runtime-scan'

const { snapshots, relayed, resolved } = vi.hoisted(() => ({
  snapshots: new Map<string, unknown>(),
  relayed: new Array<{
    method: string
    params: unknown
    envelope: unknown
    send: { idlePassive?: boolean }
  }>(),
  resolved: new Array<string>()
}))

vi.mock('electron', () => ({ app: { getPath: () => '/data' } }))
vi.mock('../runtime-environments/connections/runtime-environment-request-connections', () => ({
  getRuntimeEnvironmentStatusSnapshot: (id: string) => snapshots.get(id) ?? null
}))
vi.mock('../runtime-environments/connections/runtime-environment-relay-link', () => ({
  clearRelayDialHolds: () => {}
}))
vi.mock('../runtime-environments/relayed-wsl/relayed-wsl-host-connection', () => ({
  relayedWslHostConnection: () => ({
    request: async (
      method: string,
      params: unknown,
      _timeoutMs: number,
      envelope: unknown,
      _signal: AbortSignal | undefined,
      send: { idlePassive?: boolean }
    ) => {
      relayed.push({ method, params, envelope, send })
      const meta = { runtimeId: 'wsl-runtime' }
      if (method === 'aiVault.listSessions') {
        return {
          id: 'r',
          ok: true,
          result: { sessions: [session()], issues: [], scannedAt: '2026-12-14T00:00:00.000Z' },
          _meta: meta
        }
      }
      if (method === 'aiVault.prepareSessionResume') {
        return { id: 'r', ok: true, result: { useRealCodexHome: true }, _meta: meta }
      }
      if (method === 'aiVault.deleteSession') {
        return { id: 'r', ok: true, result: { deleted: true }, _meta: meta }
      }
      return { id: 'r', ok: false, error: { code: 'method_not_found', message: method } }
    }
  })
}))
// This client's store holds the paired machine only, never the WSL host it relays.
vi.mock('../../../shared/remote-runtime/host-store/runtime-environment-store', () => ({
  resolveEnvironment: async (_path: string, id: string) => {
    resolved.push(id)
    if (id !== 'windows') {
      throw new Error(`Unknown environment: ${id}`)
    }
    return { id, name: 'Windows', pairingRevision: 3, runtimeId: 'windows-runtime', createdAt: 1 }
  },
  listEnvironments: async () => []
}))
vi.mock('../../../shared/remote-runtime/host-catalog/runtime-environments', async (actual) => ({
  ...(await actual<object>()),
  getPreferredPairedRuntimeConnection: () => ({ endpoint: 'ws://windows' })
}))

const { registerAiVaultHandlers, _internals } = await import('./ai-vault')
const { prepareAiVaultSessionResume } = await import('./ai-vault-resume')
const {
  scanRuntimeAiVaultSessions,
  prepareRuntimeAiVaultSessionResume,
  deleteRuntimeAiVaultSession
} = await import('../../ai-vault/runtime-hosts/runtime-session-scanner')
const { noteRelayedWslHostsListed, clearRelayedWslHostIdleMarksForTests } =
  await import('../runtime-environments/relayed-wsl/relayed-wsl-host-idle-marks')

const target = { pairedEnvironmentId: 'windows', hostEnvironmentId: 'wsl:ubuntu' }
const environmentId = toRelayedWslHostEnvironmentId(target)
const executionHostId = toRuntimeExecutionHostId(environmentId)

function session() {
  return {
    id: 'codex:s1',
    executionHostId: 'local',
    agent: 'codex',
    sessionId: 's1',
    title: 'Fix the build',
    cwd: '/home/me/repo',
    branch: null,
    model: null,
    filePath: '/home/me/.codex/sessions/s1.jsonl',
    codexHome: '/home/me/.codex',
    createdAt: null,
    updatedAt: null,
    modifiedAt: '2026-12-14T00:00:00.000Z',
    messageCount: 2,
    totalTokens: 0,
    previewMessages: [],
    queuedMessageCount: 0,
    subagentTranscriptCount: 0,
    resumeCommand: 'codex resume s1',
    subagent: null
  }
}

// Wired as the desktop wires them (lazy-ai-vault-handlers.ts).
const options = {
  getUserDataPath: () => '/data',
  scanRuntimeAiVaultSessions: (
    id: string,
    args: AiVaultListArgs,
    scan?: RuntimeAiVaultScanOptions
  ) => scanRuntimeAiVaultSessions('/data', id, args, scan),
  prepareRuntimeSessionResume: (id: string, args: AiVaultPrepareSessionResumeRequest) =>
    prepareRuntimeAiVaultSessionResume('/data', id, args)
}
const list = (args: AiVaultListArgs = {}) =>
  _internals.listAiVaultSessions({ executionHostScope: executionHostId, ...args })
const idleHost: RelayedWslHostView = {
  environmentId,
  pairedEnvironmentId: 'windows',
  pairedName: 'Windows',
  label: 'Ubuntu',
  distro: 'Ubuntu',
  relay: 'ready',
  idle: true
}

beforeEach(() => {
  snapshots.clear()
  relayed.length = 0
  resolved.length = 0
  clearRelayedWslHostIdleMarksForTests()
  snapshots.set('windows', {
    verification: 'verified',
    status: { capabilities: [RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY] }
  })
  _internals.resetAiVaultCacheForTests()
  registerAiVaultHandlers(options, { handle: () => {} })
})

describe('Agent Session History for a WSL host relayed through a paired machine', () => {
  it('lists the host’s sessions through the machine’s relay', async () => {
    const result = await list()
    expect(result.issues).toEqual([])
    expect(result.sessions).toHaveLength(1)
    expect(result.sessions[0]).toMatchObject({
      executionHostId,
      sessionId: 's1',
      // Fenced to the paired machine's pairing, which every relayed call is checked on.
      hostPairingRevision: 3
    })
    expect(relayed.map(({ method, envelope }) => [method, envelope])).toEqual([
      ['aiVault.listSessions', { executionHost: 'runtime:wsl%3Aubuntu' }]
    ])
    // Only the paired machine is looked up here; the relayed id never is.
    expect(resolved).not.toContain(environmentId)
  })

  it('never wakes a host its machine listed idle on a refresh', async () => {
    noteRelayedWslHostsListed('windows', [idleHost])
    await list({ force: true })
    expect(relayed).toHaveLength(1)
    expect(relayed[0]).toMatchObject({
      method: 'aiVault.listSessions',
      send: { idlePassive: true }
    })
  })

  it('is refused before sending when the machine can’t relay', async () => {
    snapshots.set('windows', { verification: 'verified', status: { capabilities: [] } })
    const result = await list()
    expect(result.sessions).toEqual([])
    expect(result.issues[0]?.message).toMatch(/WSL host runs on/)
    expect(relayed).toEqual([])
  })

  it('resumes a listed session through the machine’s relay', async () => {
    // The panel resumes a row it listed, on the host that row names.
    const [row] = (await list()).sessions
    relayed.length = 0
    await expect(
      prepareAiVaultSessionResume(
        {
          agent: row!.agent,
          sessionId: row!.sessionId,
          filePath: row!.filePath,
          codexHome: row!.codexHome,
          executionHostId: row!.executionHostId
        },
        options
      )
    ).resolves.toEqual({ useRealCodexHome: true })
    expect(relayed.map(({ method, envelope }) => [method, envelope])).toEqual([
      ['aiVault.prepareSessionResume', { executionHost: 'runtime:wsl%3Aubuntu' }]
    ])
  })

  it('deletes a listed session only under the pairing its row was read through', async () => {
    const args = {
      agent: 'codex' as const,
      sessionId: 's1',
      filePath: '/home/me/.codex/sessions/s1.jsonl',
      executionHostId
    }
    const listed = await list()
    relayed.length = 0
    await deleteRuntimeAiVaultSession('/data', environmentId, {
      ...args,
      expectedEnvironmentPairingRevision: listed.sessions[0]!.hostPairingRevision
    })
    expect(relayed.map(({ method }) => method)).toEqual(['aiVault.deleteSession'])
    // A re-pair of the machine since the row was read refuses the delete before sending.
    relayed.length = 0
    await deleteRuntimeAiVaultSession('/data', environmentId, {
      ...args,
      expectedEnvironmentPairingRevision: 2
    }).catch(() => undefined)
    expect(relayed).toEqual([])
  })
})
