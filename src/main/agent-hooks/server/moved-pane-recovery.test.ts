import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { createRootDispatch } from '../../runtime/orchestration/db/root-dispatch-test-fixture'
import { TerminalWorkerTurnStops } from '../../runtime/orchestration/workers/turn-stops/terminal-worker-turn-stops'
import { unrefTimer } from '../../runtime/construction/orca-runtime-terminal-worker-restart-resume'
import { AgentHookServer } from './agent-hook-server'
import {
  buildBody,
  PANE,
  GOOD_PANE,
  LEAF_1,
  LEAF_2,
  postHookEvent
} from './testing/server.test-fixtures'
import { AgentTransitionDetector } from '../observations/agent-transition-detector'
import { TerminalUsageLimit } from '../../runtime/terminal/recovery/terminal-usage-limit'
import {
  rememberTerminalOnward,
  takeTerminalOnward,
  withTerminalOnwardCut
} from '../../runtime/terminal/recovery/terminal-usage-limit-onward'
import { makeRow, NOW } from '../../runtime/terminal/recovery/terminal-usage-limit.test-fixture'
import { AgentSessionResumeClaims } from '../../runtime/session-lifecycle/projection/agent-session-resume-claims'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { automaticSwitchCutIdentity } from '../../providers/accounts/automatic-account-switch'
import { filterManagedSwitchCuts } from '../../providers/accounts/automatic-switch-onward-cuts'

vi.mock('../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))
const moved = `moved-tab:${LEAF_1}`
const session = {
  agent: 'claude',
  providerSession: { key: 'session_id', id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' }
} as const
let root: string
let server: AgentHookServer
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'moved-pane-'))
  server = new AgentHookServer()
  await server.start({ env: 'production', userDataPath: join(root, 'orca') })
})
afterEach(() => {
  server.stop()
  vi.useRealTimers()
  rmSync(root, { recursive: true, force: true })
})
async function report() {
  const transcript_path = join(root, 'log.jsonl')
  const payload = { session_id: session.providerSession.id, transcript_path }
  await postHookEvent(
    server,
    buildBody({ ...payload, hook_event_name: 'SessionStart', source: 'resume' })
  )
  await postHookEvent(
    server,
    buildBody({ ...payload, hook_event_name: 'UserPromptSubmit', prompt: 'Continue' })
  )
}

for (const paneKey of [PANE, moved]) {
  it(`releases a resume hold after the first report in ${paneKey}`, async () => {
    const host: OrcaRuntimeService = Object.create(OrcaRuntimeService.prototype)
    Object.assign(host, {
      getAgentProviderSessionRowsForPaneFn: server.getStatusRowsForPaneOrHandle.bind(server),
      getAgentProviderSessionRowsForSessionFn:
        server.getProviderSessionSourceRowsForSession.bind(server)
    })
    const exits = new Map<string, () => void>()
    const claims = new AgentSessionResumeClaims({
      reported: (hold) => host['hookStoreReportsResumeHold'](hold),
      watchExit: (id, exit) => {
        exits.set(id, exit)
        return () => {
          exits.delete(id)
        }
      },
      watchReports: (cb) => server.subscribeStatusRowMutations(() => cb())
    })
    claims.claim(session, PANE)!.bind('pty-1')
    if (paneKey !== PANE) {
      server.transferPaneAuthority(PANE, paneKey, 'pty-1')
    }
    claims.claim(session, paneKey)!.bind('replacement')
    exits.get('pty-1')!()
    expect(claims.claim(session, GOOD_PANE)).toBeNull()
    await report()
    server.clearPaneState(paneKey)
    expect(claims.claim(session, GOOD_PANE)).not.toBeNull()
  })

  it(`keeps a working pane's pending switch through transfer to ${paneKey}`, async () => {
    const detector = new AgentTransitionDetector({
      resolveTabWorktreeId: () => 'wt-1',
      subscribeToPtyExit: () => () => {},
      now: Date.now
    })
    const trigger = new TerminalUsageLimit({
      isSwitchingEnabled: () => true,
      adapters: () => new Map(),
      paneMover: () => {
        throw new Error('unexpected switch')
      },
      hostLaunchHome: async () => null,
      readHookRow: (key) => detector.latestRow(key),
      phaseOf: (key) => detector.phaseOf(key),
      readCooldowns: () => ({}),
      now: Date.now
    })
    detector.subscribe((change) => trigger.observe(change))
    detector.attach(server)
    await report()
    expect(detector.phaseOf(PANE)).toBe('working')
    const pending = trigger['pendingOnwardByPane']
    remember(pending)
    if (paneKey !== PANE) {
      server.transferPaneAuthority(PANE, paneKey, 'pty-1')
    }
    expect(signedOut(pending, paneKey)?.accountId).toBe('b')
    remember(pending)
    trigger.observe({
      kind: 'seeded',
      paneKey,
      phase: 'done',
      workspace: { worktreeId: 'wt-1', sshHostId: null },
      at: NOW
    })
    expect(pending.size).toBe(0)
  })

  it(`continues the original switch when the replacement in ${paneKey} is signed out`, () => {
    const pending = new Map()
    remember(pending)
    const onward = signedOut(pending, paneKey)!
    const next = withTerminalOnwardCut(
      {
        id: `terminal:${paneKey}`,
        cut: { ...cut, turnItemId: '2' },
        subject: { kind: 'terminal', paneKey, ptyId: 'pty-1', resumes: true },
        home: { variable: 'CLAUDE_CONFIG_DIR', path: root }
      },
      onward.originalCut,
      onward,
      'b'
    )
    const handled = new Set([automaticSwitchCutIdentity(`terminal:${PANE}`, cut)])
    const result = filterManagedSwitchCuts(
      [next],
      0,
      NOW,
      'b',
      3,
      handled,
      (c) => automaticSwitchCutIdentity(c.id, c.cut),
      () => NOW + 1,
      () => true
    )
    expect(result.pending.map((c) => c.subject?.paneKey)).toEqual([paneKey])
  })
}
const cut = { chain: 0, turnItemId: '1', turnEndedAt: NOW - 2000 }
type Pending = Parameters<typeof takeTerminalOnward>[0]
function remember(pending: Pending) {
  rememberTerminalOnward(
    pending,
    PANE,
    'claude',
    {
      paneForKey: () => ({
        pty: { ptyId: 'pty-1', incarnationId: 'i' },
        session: session.providerSession
      }),
      paneAccount: () => 'b'
    },
    { ptyId: 'old' },
    'a',
    cut
  )
}
function signedOut(pending: Pending, paneKey: string) {
  return takeTerminalOnward(
    pending,
    paneKey,
    makeRow({
      paneKey,
      mainAgent: {
        state: 'done',
        stateStartedAt: NOW,
        outcome: 'failure',
        failure: { error: 'authentication_failed', message: 'signed out' }
      }
    }),
    { provider: 'claude', terminal: {} }
  )
}

// StopFailure messages captured from Claude Code 2.1.332, 2.1.341 and 2.1.358.
it.each<[string, string, string?]>([
  ['API Error: 403 This conversation belongs to another organization.', 'refusal'],
  [
    'Please run /login · API Error: 403 This conversation belongs to another organization.',
    'refusal'
  ],
  ['Login expired · Please run /login', 'sign-out'],
  ['OAuth token revoked · Please run /login', 'sign-out'],
  [
    'Your organization has disabled API key authentication · Run /login to sign in with your claude.ai account',
    'sign-out'
  ],
  ['Please run /login · API Error: 401 Invalid authentication credentials', 'sign-out'],
  ['Please run /login · API Error: 403 OAuth access token has been revoked.', 'sign-out'],
  [
    'Please run /login · API Error: 403 Account is no longer a member of the organization associated with this token.',
    'sign-out'
  ],
  ['API Error: 403 This organization has been disabled.', 'sign-out'],
  ['API Error: 403 Just a moment', 'sign-out'],
  [
    "Claude Code can't use your Claude subscription, usually because your plan has ended or a payment is past due · Pay or renew at https://claude.ai/settings/billing (if you just paid, try again shortly)",
    'sign-out',
    'oauth_org_not_allowed'
  ],
  // Additional boundary cases.
  ['API Error: 403 This conversation belongs to another account.', 'refusal'],
  ['API Error: 403 permission_error', 'request'],
  ['API Error: 403 {"error":{"type":"permission_error","message":"Permission denied"}}', 'request'],
  [
    'API Error: 403 {"error":{"type":"permission_error","message":"This organization has been disabled."}}',
    'sign-out'
  ],
  ['API Error: 403 permission_error: OAuth access token has been revoked.', 'sign-out'],
  ['', 'sign-out']
])(
  'handles a moved Claude worker once for "%s"',
  async (message, outcome, error = 'authentication_failed') => {
    const pending = new Map()
    remember(pending)
    await report()
    await postHookEvent(
      server,
      buildBody({
        session_id: session.providerSession.id,
        hook_event_name: 'StopFailure',
        error,
        last_assistant_message: message
      })
    )
    const row = server.getStatusSnapshotForPane(PANE)[0]!
    const onward = takeTerminalOnward(pending, PANE, row, { provider: 'claude', terminal: {} })
    if (outcome === 'sign-out') {
      expect(onward).toMatchObject({ accountId: 'b', signedOutAt: row.mainAgent?.stateStartedAt })
    } else {
      expect(onward).toBeNull()
    }
    expect(pending.size).toBe(0)

    const screen = message || 'No message'
    const db = new OrchestrationDb(':memory:')
    try {
      const run = db.createRun({
        objective: 'work',
        coordinatorHandle: 'term_coord',
        coordinatorPaneKey: GOOD_PANE
      })
      createRootDispatch(db, db.createTask({ spec: 'read', runId: run.id }).id, 'term_worker', PANE)
      const stops = new TerminalWorkerTurnStops({
        getDb: () => db,
        getHandle: () => 'term_worker',
        getProcessIncarnation: () => 'pty:inc',
        readHookRow: () => row,
        setTimer: unrefTimer,
        isWaitingForMail: () => false,
        readScreen: async (handle) => ({
          handle,
          status: 'running',
          tail: [screen],
          truncated: false,
          nextCursor: null
        }),
        takeOpenApproval: async () => null,
        markApprovalReported: () => {},
        notify: () => {}
      })
      await stops.reportRestingPane(PANE)
      await stops.reportRestingPane(PANE)
      const mail = db.getUnreadRunMailbox(run.id, 10, ['escalation'])
      expect(mail).toHaveLength(1)
      expect(mail[0].body).toContain(
        outcome === 'refusal' ? 'Claude refused this conversation on this account' : screen
      )
    } finally {
      db.close()
    }
  }
)

async function startCodex(transcript?: string, exported: string = PANE) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  const payload = {
    hook_event_name: 'UserPromptSubmit',
    prompt: 'Continue',
    session_id: session.providerSession.id,
    turn_id: 'turn-1',
    transcript_path: transcript
  }
  const body = buildBody(payload, { paneKey: exported, tabId: exported.split(':')[0] })
  expect((await postHookEvent(server, body, '/hook/codex')).status).toBe(204)
  expect(server.getStatusSnapshotForPane(PANE)[0]?.state).toBe('working')
}

function drag(from: string, to: string) {
  // Main commits the move, then the window announces the same addresses.
  server.transferPaneAuthority(from, to, 'pty-1', Date.now(), { authorityVerified: true })
  server.transferPaneAuthority(from, to, 'pty-1')
}

const lastTab = `last-tab:${LEAF_1}`
it.each([
  ['two drags', lastTab, 'idle'],
  ['two drags', lastTab, 'reading'],
  ['away and back', PANE, 'reading'],
  ['exported key first', lastTab, 'idle'],
  ['empty source', PANE, 'idle'],
  ['startup repair', PANE, 'idle', `tab-1:${LEAF_2}`],
  ['saved alias', PANE, 'idle', lastTab],
  ['stale fence', PANE, 'idle', lastTab],
  ['another alias first', PANE, 'idle', lastTab],
  ['follower or early terminal report', PANE, 'idle', lastTab]
])(
  'delivers one transcript-only limit after %s to %s while %s',
  async (route, destination, phase, exported?: string) => {
    const path = join(root, 'rollout.jsonl')
    writeFileSync(path, '')
    if (route === 'stale fence') {
      server['restartedStatusLaunchTokenHashByPaneKey'].set(PANE, { hash: 'a'.repeat(64) })
    } else if (route === 'another alias first') {
      drag(moved, PANE)
    } else if (exported) {
      server.ingestTerminalStatus({
        paneKey: PANE,
        tabId: 'tab-1',
        worktreeId: 'wt-1',
        ptyId: 'pty-1',
        payload: { agentType: 'codex', state: 'working', prompt: 'from terminal' }
      })
    }
    if (exported) {
      const authorityVerified = route !== 'saved alias'
      server.transferPaneAuthority(exported, PANE, 'pty-1', 5, { authorityVerified })
    }
    await startCodex(path, exported)
    if (exported) {
      expect(server.getStatusSnapshotForPane(exported)).toEqual([])
      expect(server.getStatusSnapshotForPane(PANE)[0]?.prompt).toBe('Continue')
      const alias = { legacyPaneKey: exported, stablePaneKey: PANE, ptyId: 'pty-1', updatedAt: 5 }
      expect(server['getPersistedPaneKeyAliases']()).toContainEqual(alias)
    }
    const ends: string[] = []
    server.subscribeEnrichedStatus((row) => {
      if (row.payload.state === 'done') {
        ends.push(row.paneKey)
      }
    })
    const payload = {
      type: 'task_complete',
      turn_id: 'turn-1',
      error: { message: "You've hit your usage limit.", codex_error_info: 'usage_limit_exceeded' }
    }
    appendFileSync(path, `${JSON.stringify({ type: 'event_msg', payload })}\n`)
    // Synchronous clock advances start the real file read without letting it resolve.
    vi.advanceTimersByTime(phase === 'reading' ? 1000 : 750)
    if (route === 'empty source') {
      server.transferPaneAuthority(moved, PANE)
    } else if (!exported) {
      drag(PANE, moved)
      if (route === 'exported key first') {
        server.transferPaneAuthority(PANE, destination, 'pty-1')
      }
      drag(moved, destination)
    }
    vi.advanceTimersByTime(phase === 'idle' ? 250 : 0)
    vi.useRealTimers()
    await vi.waitFor(() => expect(ends).toEqual([destination]))
    expect(server.getStatusSnapshotForPane(destination)[0]?.mainAgent?.failure?.error).toBe(
      'usage_limit_exceeded'
    )
    const usedMiddle = route === 'another alias first' || (!exported && route !== 'empty source')
    expect(server.resolvePaneAuthorityOwner(moved)).toBe(usedMiddle ? destination : moved)
    for (const key of [PANE, moved].filter((key) => key !== destination)) {
      expect(server.getStatusSnapshotForPane(key)).toEqual([])
    }
    expect(server['transcriptPollScheduler'].peek(destination)).toBeUndefined()
  }
)

it('does not create a poll when a working pane without a rollout moves and returns', async () => {
  await startCodex()
  server.transferPaneAuthority(PANE, moved, 'pty-1')
  expect(server['transcriptPollScheduler'].peek(moved)).toBeUndefined()
  server.returnPaneAuthority(PANE, 'pty-1')
  expect(server['transcriptPollScheduler'].peek(PANE)).toBeUndefined()
  expect(server.getStatusSnapshotForPane(PANE)[0]?.state).toBe('working')
})

it('ignores duplicate moves before the terminal posts its first hook', () => {
  drag(PANE, moved)
  drag(moved, lastTab)
  expect(server.resolvePaneAuthorityOwner(PANE)).toBe(lastTab)
  expect(server.resolvePaneAuthorityOwner(moved)).toBe(lastTab)
})
