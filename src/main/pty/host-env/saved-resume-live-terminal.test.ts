import { expect, it, vi } from 'vitest'
import { syncCustomCliProcessConfigs } from '#shared/agent-status/process/custom-cli-process-registry'
import { agentHookRuntimeDeps } from '../../agent-hooks/runtime/agent-hook-runtime-deps'
import type { AgentHookServer } from '../../agent-hooks/server/agent-hook-server'
import { ProviderSessionStatusRows } from '../../agent-hooks/server/rows/provider-session-status-rows'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { makePty, makeRow } from '../../runtime/terminal/recovery/terminal-usage-limit.test-fixture'
import {
  admitColdRestoreReattach,
  admitResumeSpawn,
  savedResumeResult
} from './saved-resume-admission'

vi.mock('../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))
vi.mock('#shared/agent-status/process/agent-process-presence-probe', () => ({
  probeAgentProcessPresence: async () => 'exited'
}))

const RESTORING = 'tab-2:22222222-2222-4222-8222-222222222222'
const OTHER = 'tab-1:11111111-1111-4111-8111-111111111111'
const providerSession = { key: 'session_id', id: '019fd532-7c11-7a90-b6de-4e1a2c3d5f60' } as const

type OtherPane = {
  live: boolean | null
  presence?: 'exited'
  /** When this run started the other pane's shell; absent for one that outlived a restart. */
  startedAt?: number
  /** The other pane cold-restored in this run, under the decision made for it then. */
  coldRestored?: true
  /** The other pane was asked to restore this session, which had moved into the one compared. */
  movedFrom?: string
}

async function verdicts(other: OtherPane, rowPaneKey = OTHER, hooks?: AgentHookServer) {
  const row = makeRow({ paneKey: rowPaneKey, providerSession, state: 'working', receivedAt: 1_000 })
  const status =
    hooks && agentHookRuntimeDeps(hooks, { read: () => ({ kind: 'unobserved' }) }, () => ({}))
  const pty = { ...makePty('pty-other'), incarnationId: 'inc-1', paneKey: OTHER }
  const runtime = new OrcaRuntimeService(partialRuntimeStore({}), undefined, {
    getPaneAgentIdentity: status?.getPaneAgentIdentity,
    checkHookAgentPresence: status?.checkHookAgentPresence ?? (async () => other.presence ?? null)
  })
  runtime.parts.ptyHost.setPtyController({
    getForegroundProcess: async () => null,
    write: () => true,
    kill: () => true,
    probePtyLiveness: async () => other.live
  })
  const { host, records, agents } = runtime.parts
  records.terminalIdentity.createPty(pty)
  Object.assign(records['panes'], { captureReader: () => (terminal: typeof pty) => terminal })
  Object.assign(agents, {
    getAgentRowsForProviderSession: status?.getAgentProviderSessionRowsForSession ?? (() => [row]),
    getAgentProviderSessionRows: status?.getAgentProviderSessionSnapshot ?? (() => [row])
  })
  Object.assign(host, {
    openAgentSessionRecordStore: async () => ({
      listConversations: () => [],
      getVisibleSessionTabIndex: () => ({ present: true, sessionIds: [] })
    })
  })
  if (other.startedAt !== undefined) {
    runtime.parts.records.terminalRunFacts.recordSpawnCommit({
      id: 'pty-other',
      spawnRequestedAt: other.startedAt
    })
  }
  if (other.coldRestored) {
    const decision = await admitColdRestoreReattach(
      runtime,
      { coldRestore: true },
      { paneKey: OTHER, saved: undefined },
      null
    )
    expect(decision?.verdict).toBe('admitted')
    runtime.parts.launches.rememberSavedTerminalLaunchResult(
      'pty-other',
      savedResumeResult(decision)
    )
  }
  if (other.movedFrom) {
    runtime.parts.launches.rememberSavedTerminalLaunchResult('pty-other', {
      savedResumeDecision: {
        agent: 'claude',
        providerSession: { key: 'session_id', id: other.movedFrom },
        verdict: 'admitted'
      },
      resumeProviderSession: providerSession
    })
  }
  const fresh = await admitResumeSpawn(
    runtime,
    { launchAgent: 'claude', resumeOrigin: 'saved', resumeProviderSession: providerSession },
    null,
    RESTORING
  )
  const reattach = await admitColdRestoreReattach(
    runtime,
    { coldRestore: true },
    {
      paneKey: RESTORING,
      saved: {
        paneKey: RESTORING,
        worktreeId: 'wt-1',
        agent: 'claude',
        providerSession,
        prompt: '',
        state: 'waiting',
        capturedAt: 1,
        updatedAt: 1
      }
    },
    null
  )
  return [fresh?.verdict, reattach?.verdict]
}

it.each<[string, OtherPane]>([
  ['is live', { live: true }],
  ['cannot be checked', { live: null }],
  ['was itself restored into it', { live: true, startedAt: 2_000, coldRestored: true }],
  [
    'was restored into the session it moved to',
    { live: true, startedAt: 2_000, movedFrom: '10000000-0000-4000-8000-000000000001' }
  ]
])('never resumes a conversation whose other terminal %s', async (_name, other) => {
  expect(await verdicts(other)).toEqual(['unverifiable', 'unverifiable'])
})

it.each<[string, OtherPane]>([
  ['terminal is gone', { live: false }],
  ['agent exited in a live shell', { live: true, presence: 'exited' }],
  ['shell only replaced the one that ran it', { live: true, startedAt: 2_000 }]
])('restores a conversation when the other %s', async (_name, other) => {
  expect(await verdicts(other)).toEqual(['admitted', 'admitted'])
})

it('finds a custom Claude agent that still runs the conversation its record saved as Claude', async () => {
  syncCustomCliProcessConfigs([
    { id: 'claude-work', name: 'Work', command: 'claude', args: [], hookPreset: 'claude-hooks' }
  ])
  try {
    const row = makeRow({ paneKey: OTHER, providerSession, agentType: 'claude-work' })
    const rows = new ProviderSessionStatusRows({
      snapshot: () => [row],
      snapshotForPane: () => [row]
    })
    expect(rows.forSession('claude', providerSession)).toEqual([row])
  } finally {
    syncCustomCliProcessConfigs([])
  }
})
