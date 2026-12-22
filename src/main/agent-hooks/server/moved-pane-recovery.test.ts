import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentHookServer } from './agent-hook-server'
import { buildBody, PANE, GOOD_PANE, LEAF_1, postHookEvent } from './testing/server.test-fixtures'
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
  rmSync(root, { recursive: true, force: true })
})
async function report() {
  const payload = {
    session_id: session.providerSession.id,
    transcript_path: join(root, 'log.jsonl')
  }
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
