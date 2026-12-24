import { describe, expect, it } from 'vitest'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { getDefaultNotificationSettings } from '../../../../shared/notifications/notification-settings-defaults'
import type { RuntimeClientEvent } from '../../../../shared/remote-runtime/session-graph/runtime-client-events'
import type { MobileNotificationDispatchEvent } from './runtime-mobile-notification-controller'
import { TerminalAgentPhonePush } from './terminal-agent-phone-push'

const PANE_KEY = 'tab-1:11111111-1111-4111-8111-111111111111'
const WORKTREE_ID = 'repo::/tmp/wt'
const APPROVAL_TITLE = 'Claude Code - action required'

function createHarness(initialTitle: string | null, row: AgentStatusIpcPayload | null) {
  let currentTitle = initialTitle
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
    readTerminalTitle: () => currentTitle,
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
        facts: [{ kind: 'agent-idle', title: currentTitle ?? '' }]
      }
    })
    flushTimers()
  }
  const emitBell = (): void => {
    emit({
      type: 'terminalSideEffects',
      batch: {
        ptyId: 'pty-1',
        seq: 2,
        worktreeId: WORKTREE_ID,
        paneKey: PANE_KEY,
        facts: [{ kind: 'bell' }]
      }
    })
  }
  const setTitle = (next: string | null): void => {
    currentTitle = next
  }
  return { dispatched, finishTurn, idleTitle, emitBell, flushTimers, setTitle }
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

  it('resolves the live display title when a deferred bell fires and falls back to captured title if cleared', () => {
    const updated = createHarness('Initial title', null)
    updated.emitBell()
    updated.setTitle('Updated title')
    updated.flushTimers()

    expect(updated.dispatched).toHaveLength(1)
    expect(updated.dispatched[0].body).toBe('repo · Updated title')

    const fallback = createHarness('Captured title', null)
    fallback.emitBell()
    fallback.setTitle(null)
    fallback.flushTimers()

    expect(fallback.dispatched).toHaveLength(1)
    expect(fallback.dispatched[0].body).toBe('repo · Captured title')
  })

  it('suppresses mobile pushes when the workspace host is hidden', () => {
    const dispatched: MobileNotificationDispatchEvent[] = []
    let currentRow: AgentStatusIpcPayload = { ...doneRow(), connectionId: 'prod-box' }
    const push = new TerminalAgentPhonePush({
      hasWindow: () => false,
      readNotificationSettings: () => ({
        ...getDefaultNotificationSettings(),
        enabled: true,
        agentNeedsInput: true,
        agentTaskComplete: true
      }),
      readWorkspaceLabels: () => ({ repoLabel: 'repo', worktreeLabel: 'wt' }),
      isWorkspaceMuted: () => false,
      isHostHidden: (hostId) => hostId === 'ssh:prod-box',
      readOrchestration: () => undefined,
      readTerminalTitle: () => APPROVAL_TITLE,
      readHookRow: () => currentRow,
      dispatch: (event) => dispatched.push(event),
      onClientEvent: () => () => {},
      setTimer: () => ({ cancel: () => {} }),
      now: () => 1_000_000
    })

    push.observe({
      kind: 'moved',
      paneKey: PANE_KEY,
      workspace: { worktreeId: WORKTREE_ID, sshHostId: 'ssh:prod-box' },
      from: 'working',
      to: 'done',
      at: 1_000_000,
      transition: 'turn-finished'
    })
    expect(dispatched).toHaveLength(0)

    currentRow = doneRow()
    push.observe({
      kind: 'moved',
      paneKey: PANE_KEY,
      workspace: { worktreeId: WORKTREE_ID, sshHostId: null },
      from: 'working',
      to: 'done',
      at: 1_000_000,
      transition: 'turn-finished'
    })
    expect(dispatched).toHaveLength(1)
  })
})
