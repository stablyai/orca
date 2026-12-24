import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { agentHookRuntimeDeps } from '../../../agent-hooks/runtime/agent-hook-runtime-deps'
import { AgentHookServer } from '../../../agent-hooks/server/agent-hook-server'
import { buildBody, postHookEvent } from '../../../agent-hooks/server/testing/server.test-fixtures'
import { partialRuntimeStore } from '../../../runtime/construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import {
  makePty,
  makeRow
} from '../../../runtime/terminal/recovery/terminal-usage-limit.test-fixture'
import {
  admitColdRestoreReattach,
  admitResumeSpawn,
  savedResumeResult
} from './saved-resume-admission'

vi.mock('../../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))
vi.mock('../../../../shared/agent-status/process/agent-process-presence-probe', () => ({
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
}

async function verdicts(other: OtherPane, rowPaneKey = OTHER, hooks?: AgentHookServer) {
  const row = makeRow({ paneKey: rowPaneKey, providerSession, state: 'working', receivedAt: 1_000 })
  const status =
    hooks && agentHookRuntimeDeps(hooks, { read: () => ({ kind: 'unobserved' }) }, () => ({}))
  const pty = { ...makePty('pty-other'), incarnationId: 'inc-1', paneKey: OTHER }
  const runtime = new OrcaRuntimeService(partialRuntimeStore({}))
  runtime.setPtyController({
    getForegroundProcess: async () => null,
    write: () => true,
    kill: () => true,
    probePtyLiveness: async () => other.live
  })
  Object.assign(runtime, {
    ptysById: new Map([[pty.ptyId, pty]]),
    captureTerminalPaneReader: () => (terminal: typeof pty) => terminal,
    getAgentRowsForProviderSession: status?.getAgentProviderSessionRowsForSession ?? (() => [row]),
    getAgentProviderSessionRows: status?.getAgentProviderSessionSnapshot ?? (() => [row]),
    getPaneAgentIdentityFn: status?.getPaneAgentIdentity ?? null,
    checkHookAgentPresenceFn:
      status?.checkHookAgentPresence ?? (async () => other.presence ?? null),
    openAgentSessionRecordStore: async () => ({
      listConversations: () => [],
      getVisibleSessionTabIndex: () => ({ present: true, sessionIds: [] })
    })
  })
  if (other.startedAt !== undefined) {
    runtime.terminalRunFacts.recordSpawnCommit({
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
    runtime.rememberSavedTerminalLaunchResult('pty-other', savedResumeResult(decision))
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
  ['was itself restored into it', { live: true, startedAt: 2_000, coldRestored: true }]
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

it("does not hold a pane's restore against its own row", async () => {
  expect(await verdicts({ live: true }, RESTORING)).toEqual(['admitted', 'admitted'])
})

async function withHooks(
  ending: readonly { hook_event_name: string; reason?: string }[],
  check: (hooks: AgentHookServer, relaunched: OtherPane) => Promise<void>
) {
  const userDataPath = mkdtempSync(join(tmpdir(), 'orca-relaunched-agent-'))
  const hooks = new AgentHookServer()
  try {
    await hooks.start({ env: 'production', userDataPath })
    const agentProcess = JSON.stringify({ pid: 4001, platform: process.platform, startTime: 'b' })
    const events = [
      { hook_event_name: 'SessionStart' },
      { hook_event_name: 'UserPromptSubmit' },
      ...ending
    ]
    for (const event of events) {
      await postHookEvent(
        hooks,
        buildBody(
          { ...event, source: 'startup', prompt: 'task', session_id: providerSession.id },
          { paneKey: OTHER, agentProcess }
        )
      )
    }
    const [row] = hooks.getStatusSnapshot()
    await check(hooks, { live: true, startedAt: row!.receivedAt + 1, coldRestored: true })
  } finally {
    hooks.stop()
    rmSync(userDataPath, { recursive: true, force: true })
  }
}

it('holds a conversation for a relaunched agent whose row still names its dead process', async () => {
  await withHooks([], async (hooks, relaunched) => {
    expect(hooks.hasVerifiableAgentProcess(OTHER)).toBe(true)
    expect(await verdicts(relaunched, OTHER, hooks)).toEqual(['unverifiable', 'unverifiable'])
    expect(hooks.paneAgentIdentity(OTHER)?.ended).toBe(false)
    // The same dead process frees a shell this run did not start.
    expect(await verdicts({ live: true }, OTHER, hooks)).toEqual(['admitted', 'admitted'])
  })
})

it('restores a conversation whose other pane came back as a shell after a mid-turn quit', async () => {
  const quitMidTurn = [{ hook_event_name: 'SessionEnd', reason: 'prompt_input_exit' }]
  await withHooks(quitMidTurn, async (hooks, restoredShell) => {
    expect(await verdicts(restoredShell, OTHER, hooks)).toEqual(['admitted', 'admitted'])
  })
})
