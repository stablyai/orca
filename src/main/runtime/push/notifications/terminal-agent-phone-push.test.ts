import { describe, expect, it } from 'vitest'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { getDefaultNotificationSettings } from '../../../../shared/notifications/notification-settings-defaults'
import type { RuntimeClientEvent } from '../../../../shared/remote-runtime/session-graph/runtime-client-events'
import type { MobileNotificationDispatchEvent } from './runtime-mobile-notification-controller'
import { TerminalAgentPhonePush } from './terminal-agent-phone-push'

const PANE_KEY = 'tab-1:11111111-1111-4111-8111-111111111111'
const WORKTREE_ID = 'repo::/tmp/wt'
const APPROVAL_TITLE = 'Claude Code - action required'

function createHarness(title: string, row: AgentStatusIpcPayload | null) {
  const dispatched: MobileNotificationDispatchEvent[] = []
  const timers: (() => void)[] = []
  let emit: (event: RuntimeClientEvent) => void = () => {}
  const push = new TerminalAgentPhonePush({
    hasWindow: () => false,
    // Needs input on, task complete off: an approval wait must still reach the phone as allowed.
    readNotificationSettings: () => ({
      ...getDefaultNotificationSettings(),
      enabled: true,
      agentNeedsInput: true,
      agentTaskComplete: false
    }),
    readWorkspaceLabels: () => ({ repoLabel: 'repo', worktreeLabel: 'wt' }),
    isWorkspaceMuted: () => false,
    readOrchestration: () => undefined,
    readTerminalTitle: () => title,
    readHookRow: () => row,
    dispatch: (event) => dispatched.push(event),
    onClientEvent: (listener) => {
      emit = listener
      return () => {}
    },
    setTimer: (run) => {
      timers.push(run)
      return { cancel: () => {} }
    },
    now: () => 1_000_000
  })
  const flushTimers = (): void => {
    while (timers.length > 0) {
      timers.shift()?.()
    }
  }
  const finishTurn = (): void =>
    push.observe({
      kind: 'moved',
      paneKey: PANE_KEY,
      workspace: { worktreeId: WORKTREE_ID, sshHostId: null },
      from: 'working',
      to: 'done',
      at: 1_000_000,
      transition: 'turn-finished'
    })
  const idleTitle = (): void => {
    emit({
      type: 'terminalSideEffects',
      batch: {
        ptyId: 'pty-1',
        seq: 1,
        worktreeId: WORKTREE_ID,
        paneKey: PANE_KEY,
        facts: [{ kind: 'agent-idle', title }]
      }
    })
    flushTimers()
  }
  return { dispatched, finishTurn, idleTitle }
}

const doneRow = (): AgentStatusIpcPayload => ({
  state: 'done',
  prompt: 'fix the parser',
  agentType: 'claude',
  interrupted: true,
  paneKey: PANE_KEY,
  connectionId: null,
  receivedAt: 1_000_000,
  stateStartedAt: 999_000
})

describe('TerminalAgentPhonePush approval titles', () => {
  it('sends an approval title over a done hook row as needs input', () => {
    const harness = createHarness(APPROVAL_TITLE, doneRow())
    harness.finishTurn()

    expect(harness.dispatched).toHaveLength(1)
    expect(harness.dispatched[0]).not.toHaveProperty('desktopAllowed')
    expect(harness.dispatched[0]).toMatchObject({
      agentState: 'blocked',
      title: 'repo / wt - Claude needs input'
    })
  })

  it('sends an approval title without a hook row as the title agent needing input', () => {
    const harness = createHarness(APPROVAL_TITLE, null)
    harness.idleTitle()

    expect(harness.dispatched).toHaveLength(1)
    expect(harness.dispatched[0]).not.toHaveProperty('desktopAllowed')
    expect(harness.dispatched[0]).toMatchObject({
      agentState: 'blocked',
      title: 'repo / wt - Claude needs input'
    })
  })

  it('keeps a plain title over a done hook row as a task-complete alert', () => {
    const harness = createHarness('Claude Code', doneRow())
    harness.finishTurn()

    expect(harness.dispatched).toHaveLength(1)
    expect(harness.dispatched[0]).toMatchObject({
      agentState: 'done',
      desktopAllowed: false,
      title: 'repo / wt - Claude stopped'
    })
  })
})
