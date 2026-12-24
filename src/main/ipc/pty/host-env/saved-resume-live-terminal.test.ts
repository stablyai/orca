import { expect, it } from 'vitest'
import { partialRuntimeStore } from '../../../runtime/construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import {
  makePty,
  makeRow
} from '../../../runtime/terminal/recovery/terminal-usage-limit.test-fixture'
import { admitColdRestoreReattach, admitResumeSpawn } from './saved-resume-admission'

const RESTORING = 'tab-2:22222222-2222-4222-8222-222222222222'
const OTHER = 'tab-1:11111111-1111-4111-8111-111111111111'
const providerSession = { key: 'session_id', id: '019fd532-7c11-7a90-b6de-4e1a2c3d5f60' } as const

type OtherPane = {
  live: boolean | null
  presence?: 'exited'
  /** When this run started the other pane's shell; absent for one that outlived a restart. */
  startedAt?: number
  resumedHere?: true
}

async function verdicts(other: OtherPane, rowPaneKey = OTHER) {
  const row = makeRow({ paneKey: rowPaneKey, providerSession, state: 'working', receivedAt: 1_000 })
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
    getAgentRowsForProviderSession: () => [row],
    getAgentProviderSessionRows: () => [row],
    checkHookAgentPresenceFn: async () => other.presence ?? null,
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
  if (other.resumedHere) {
    runtime.rememberSavedTerminalLaunchResult('pty-other', {
      savedResumeDecision: { agent: 'claude', providerSession, verdict: 'admitted' }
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
  ['was itself restored into it', { live: true, startedAt: 2_000, resumedHere: true }]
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
