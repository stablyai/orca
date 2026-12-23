import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import {
  AgentSessionClaimSigner,
  localAgentSessionExecutionNamespace
} from '../../../runtime/agent-session/ownership/agent-session-claim-identity'
import type { CodexSessionHandoverResult } from '../../../daemon/protocol/daemon-codex-handover'
import type { PtyProcessInfo } from '../../../providers/pty/process-info'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import { CodexSessionResumeCoordinator } from './codex-session-resume-coordinator'
import type { AgentProviderSessionMetadata } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import { ClaimedAgentPtyOwnerRegistry } from '../../../../shared/agent-session/lifecycle/leases/claimed-agent-pty-owner'
import { prepareCodexSessionClaimAdoption } from './codex-session-claim-adoption'

const lock = vi.hoisted((): { state: 'held' | 'idle' | 'unknown' } => ({ state: 'held' }))
vi.mock('../shared-store/codex-thread-writer-locks', () => ({
  probeCodexThreadWriterLock: async () => lock.state
}))

const roots: string[] = []
afterEach(() => {
  lock.state = 'held'
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

function home(): string {
  const root = mkdtempSync(join(tmpdir(), 'orca-codex-resume-'))
  roots.push(root)
  return normalizeRuntimePathForComparison(realpathSync(root))
}

const providerSession = {
  key: 'session_id' as const,
  id: '0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b',
  transcriptPath: '/rollout.jsonl'
}
const signer = new AgentSessionClaimSigner('test-host', Buffer.alloc(32, 1))
const claimFor = (workspaceId: string, session: AgentProviderSessionMetadata, codexHome: string) =>
  signer.createClaim({
    namespace: {
      ...localAgentSessionExecutionNamespace('codex'),
      providerRoot: `codex-home:${codexHome}`
    },
    identity: { agent: 'codex', providerSession: session },
    canonicalWorktreeId: workspaceId
  })

function owner(codexHome: string): PtyProcessInfo {
  return {
    id: 'pty-owner',
    incarnationId: 'incarnation-1',
    cwd: '/workspace',
    title: 'Codex',
    agentSessionOwners: [
      {
        claim: claimFor('workspace', providerSession, codexHome),
        generation: 'generation-1',
        phase: 'live',
        ptyId: 'pty-owner',
        surface: {
          worktreeId: 'workspace',
          tabId: 'tab',
          leafId: '00000000-0000-4000-8000-000000000001',
          terminalHandle: 'term_owner'
        }
      }
    ]
  }
}

it('keeps a same-thread owner from another account outside the handover authority', async () => {
  const source = home()
  const other = home()
  const coordinator = new CodexSessionResumeCoordinator({
    getProvider: () => ({
      listProcesses: async () => [owner(other)],
      providesAgentSessionOwnerListings: () => true,
      handoverIdleCodex: async () => {
        throw new Error('must never hand over another account')
      }
    }),
    findPaneOwner: async () => null,
    ownerPane: () => ({ kind: 'absent' }),
    claimFor
  })
  expect(
    await coordinator.inspect({ codexHome: source, providerSession, freshLaunch: true })
  ).toEqual({ kind: 'blocked', reason: 'external' })
})

it('shares one pending handover across different panes and retains a failed release for both', async () => {
  const codexHome = home()
  let handovers = 0
  let finish: (value: CodexSessionHandoverResult) => void = () => {}
  const released = new Promise<CodexSessionHandoverResult>((resolve) => {
    finish = resolve
  })
  let began: () => void = () => {}
  const started = new Promise<void>((resolve) => {
    began = resolve
  })
  const coordinator = new CodexSessionResumeCoordinator({
    getProvider: () => ({
      listProcesses: async () => [owner(codexHome)],
      providesAgentSessionOwnerListings: () => true,
      handoverIdleCodex: async () => {
        handovers++
        began()
        return released
      }
    }),
    findPaneOwner: async () => null,
    ownerPane: () => ({ kind: 'absent' }),
    claimFor
  })
  const first = coordinator.inspect({
    codexHome,
    providerSession,
    freshLaunch: true,
    ownPaneKey: 'first'
  })
  await started
  const second = coordinator.inspect({
    codexHome,
    providerSession,
    freshLaunch: true,
    ownPaneKey: 'second'
  })
  // The history probe may allow an adoption; that must never approve a pending physical spawn.
  expect(await coordinator.inspect({ codexHome, providerSession })).toEqual({ kind: 'ready' })
  finish({ kind: 'blocked', reason: 'release_timeout' })
  expect(await first).toEqual({
    kind: 'blocked',
    reason: 'release_timeout',
    owner: {
      executionHostId: 'local',
      workspaceId: 'workspace',
      paneKey: 'tab:00000000-0000-4000-8000-000000000001',
      ptyId: 'pty-owner'
    }
  })
  expect(await second).toEqual(await first)
  expect(handovers).toBe(1)
})

it.each(['workspace', 'another-workspace'])(
  'releases an orphan claim before the registry can adopt its absent surface in %s',
  async (workspaceId) => {
    const codexHome = home()
    let processes = [owner(codexHome)]
    const original = processes[0].agentSessionOwners![0]
    const registry = new ClaimedAgentPtyOwnerRegistry()
    registry.reconcileAuthoritative([original])
    const claim = claimFor(workspaceId, providerSession, codexHome)
    const surface = { ...original.surface, worktreeId: workspaceId, tabId: 'new-tab' }
    const coordinator = new CodexSessionResumeCoordinator({
      getProvider: () => ({
        listProcesses: async () => processes,
        providesAgentSessionOwnerListings: () => true,
        handoverIdleCodex: async () => {
          processes = []
          return { kind: 'released' }
        }
      }),
      findPaneOwner: async () => null,
      ownerPane: () => ({ kind: 'absent' }),
      claimFor
    })
    if (workspaceId === 'another-workspace') {
      await expect(
        registry.ensure({ claim, surface, spawn: async () => ({ ptyId: 'premature' }) })
      ).rejects.toThrow('agent_session_conflict')
    }
    await prepareCodexSessionClaimAdoption({
      registry,
      claim,
      surface,
      inspect: (adoptingOwner) =>
        coordinator.inspect({
          codexHome,
          providerSession,
          freshLaunch: true,
          ownPaneKey: `new-tab:${surface.leafId}`,
          adoptingOwner
        }),
      reconcile: async () =>
        registry.reconcileAuthoritative(
          processes.flatMap((process) => process.agentSessionOwners ?? [])
        )
    })
    const result = await registry.ensure({
      claim,
      surface,
      spawn: async () => ({ ptyId: 'fresh-owner' })
    })
    expect(result.disposition).toBe('created')
    expect(result.owner.ptyId).toBe('fresh-owner')
    expect(result.owner.surface.tabId).toBe('new-tab')
    expect(registry.list().map((binding) => binding.ptyId)).toEqual(['fresh-owner'])
  }
)

it('adopts its exact disconnected pane but refuses to quit an owner whose surface is unknown', async () => {
  const codexHome = home()
  const process = owner(codexHome)
  const original = process.agentSessionOwners![0]
  const registry = new ClaimedAgentPtyOwnerRegistry()
  registry.reconcileAuthoritative([original])
  lock.state = 'unknown'
  let paneState: 'bound' | 'unbound' | 'unknown' = 'bound'
  const coordinator = new CodexSessionResumeCoordinator({
    getProvider: () => ({
      listProcesses: async () => [process],
      providesAgentSessionOwnerListings: () => true,
      handoverIdleCodex: async () => {
        throw new Error('must not quit a bound or unknown pane')
      }
    }),
    findPaneOwner: async () => null,
    ownerPane: () =>
      paneState === 'bound' ? { kind: 'bound', connected: false } : { kind: paneState },
    claimFor
  })
  const prepare = () =>
    prepareCodexSessionClaimAdoption({
      registry,
      claim: original.claim,
      surface: original.surface,
      inspect: (adoptingOwner) =>
        coordinator.inspect({
          codexHome,
          providerSession,
          freshLaunch: true,
          ownPaneKey: `tab:${original.surface.leafId}`,
          adoptingOwner
        }),
      reconcile: async () => registry.reconcileAuthoritative([original])
    })
  await prepare()
  const adopted = await registry.ensure({
    claim: original.claim,
    surface: original.surface,
    spawn: async () => {
      throw new Error('must adopt the existing writer')
    }
  })
  expect(adopted.disposition).toBe('adopted')
  expect(adopted.owner.ptyId).toBe('pty-owner')
  paneState = 'unbound'
  await prepare()
  paneState = 'unknown'
  await expect(prepare()).rejects.toThrow('codex_session_resume_ownership:')
  expect(registry.list()).toEqual([original])
})
