import { describe, expect, it } from 'vitest'
import type {
  AgentPhase,
  AgentTransition
} from '../../../../shared/agent-status/lifecycle/agent-transitions'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { getDefaultNotificationSettings } from '../../../../shared/notifications/notification-settings-defaults'
import type { RuntimeClientEvent } from '../../../../shared/remote-runtime/session-graph/runtime-client-events'
import type { TerminalSideEffectFact } from '../../../../shared/terminal/output/terminal-side-effect-facts'
import type { MobileNotificationDispatchEvent } from './runtime-mobile-notification-controller'
import { TerminalAgentPhonePush } from './terminal-agent-phone-push'

const WORKTREE = 'repo-1::/work/feature'
const workspace = { worktreeId: WORKTREE, sshHostId: null }

function windowlessHost(
  settings: { agentTaskComplete?: boolean } = {},
  host: { hasWindow?: () => boolean; worktreeLabel?: () => string } = {}
) {
  let clock = 1_000_000
  let timers: { at: number; run: () => void; live: boolean }[] = []
  const hookRows = new Map<string, AgentStatusIpcPayload>()
  const sent: MobileNotificationDispatchEvent[] = []
  const clientListeners: ((event: RuntimeClientEvent) => void)[] = []
  const push = new TerminalAgentPhonePush({
    hasWindow: host.hasWindow ?? (() => false),
    readNotificationSettings: () => ({
      ...getDefaultNotificationSettings(),
      terminalBell: true,
      ...settings
    }),
    readWorkspaceLabels: () => ({ worktreeLabel: host.worktreeLabel?.() ?? 'feature' }),
    isWorkspaceMuted: () => false,
    readOrchestration: () => undefined,
    readTerminalTitle: () => null,
    readHookRow: (paneKey) => hookRows.get(paneKey) ?? null,
    dispatch: (event) => sent.push(event),
    onClientEvent: (listener) => {
      clientListeners.push(listener)
      return () => {}
    },
    setTimer: (run, delayMs) => {
      const timer = { at: clock + delayMs, run, live: true }
      timers.push(timer)
      return { cancel: () => (timer.live = false) }
    },
    now: () => clock
  })
  const advance = (ms: number) => {
    clock += ms
    const due = timers.filter((timer) => timer.live && timer.at <= clock)
    timers = timers.filter((timer) => !due.includes(timer))
    for (const timer of due) {
      timer.run()
    }
  }
  const moved = (paneKey: string, to: AgentPhase, transition: AgentTransition): void =>
    push.observe({ kind: 'moved', paneKey, workspace, from: 'working', to, at: clock, transition })
  const facts = (paneKey: string, ...chunk: TerminalSideEffectFact[]) =>
    clientListeners.forEach((listener) =>
      listener({
        type: 'terminalSideEffects',
        batch: {
          ptyId: 'pty',
          seq: 1,
          facts: chunk,
          worktreeId: WORKTREE,
          paneKey
        }
      })
    )
  return { push, hookRows, sent, advance, moved, facts, now: () => clock }
}

describe('TerminalAgentPhonePush on a windowless host', () => {
  it("keeps a background task's wakeup quiet until the person joins its turn", () => {
    const host = windowlessHost()
    const pane = 'tab-1:leaf-1'
    const wakeupEnd: AgentStatusIpcPayload = {
      paneKey: pane,
      agentType: 'claude',
      connectionId: null,
      prompt: 'watch',
      state: 'done',
      receivedAt: host.now(),
      stateStartedAt: host.now(),
      mainAgent: { state: 'done', taskWakeup: true, stateStartedAt: host.now() }
    }
    host.hookRows.set(pane, wakeupEnd)
    host.moved(pane, 'done', 'turn-finished')
    host.advance(5_000)
    expect(host.sent).toEqual([])

    host.hookRows.set(pane, {
      ...wakeupEnd,
      prompt: 'also this',
      mainAgent: { state: 'done', stateStartedAt: host.now() }
    })
    host.push.observe({ kind: 'observed', paneKey: pane, workspace, phase: 'done', at: host.now() })
    host.advance(5_000)
    expect(host.sent.map((event) => [event.source, event.paneKey])).toEqual([
      ['agent-task-complete', pane]
    ])
  })

  it('keeps quiet a finish its late prompt event reveals as a wakeup', () => {
    const host = windowlessHost()
    const pane = 'tab-1:leaf-1'
    const end: AgentStatusIpcPayload = {
      paneKey: pane,
      agentType: 'claude',
      connectionId: null,
      prompt: 'watch',
      state: 'done',
      receivedAt: host.now(),
      stateStartedAt: host.now(),
      mainAgent: { state: 'done', stateStartedAt: host.now() }
    }
    host.hookRows.set(pane, { ...end, state: 'working', stateStartedAt: host.now() - 1 })
    host.push.observe({ kind: 'observed', paneKey: pane, workspace, phase: 'working', at: 0 })
    host.hookRows.set(pane, end)
    host.moved(pane, 'done', 'turn-finished')
    host.advance(200)
    host.hookRows.set(pane, { ...end, mainAgent: { ...end.mainAgent!, taskWakeup: true } })
    host.push.observe({ kind: 'observed', paneKey: pane, workspace, phase: 'done', at: host.now() })
    host.advance(5_000)
    expect(host.sent).toEqual([])
  })

  it('pushes a wakeup the person joins after it carried their announced finish', () => {
    const host = windowlessHost()
    const pane = 'tab-1:leaf-1'
    const turn = { paneKey: pane, agentType: 'claude', connectionId: null, prompt: 'go' } as const
    function working(turnCompletedAt: number | undefined, taskWakeup?: true): void {
      host.hookRows.set(pane, {
        ...turn,
        state: 'working',
        receivedAt: host.now(),
        stateStartedAt: 1_000,
        ...(turnCompletedAt === undefined ? {} : { turnCompletedAt }),
        mainAgent: {
          state: 'working',
          stateStartedAt: host.now(),
          ...(taskWakeup ? { taskWakeup } : {})
        }
      })
      host.push.observe({ kind: 'observed', paneKey: pane, workspace, phase: 'working', at: 0 })
    }
    working(undefined)
    working(2_000)
    host.advance(5_000)
    working(2_000, true)
    working(3_000)
    host.advance(5_000)
    expect(host.sent.map((event) => event.source)).toEqual([
      'agent-task-complete',
      'agent-task-complete'
    ])
  })

  it('pushes the next turn that started carrying the last held finish', () => {
    const host = windowlessHost()
    const pane = 'tab-1:leaf-1'
    const turn = { paneKey: pane, agentType: 'claude', connectionId: null } as const
    function working(
      prompt: string,
      turnCompletedAt: number | undefined,
      lead: 'working' | 'done'
    ) {
      host.hookRows.set(pane, {
        ...turn,
        prompt,
        state: 'working',
        receivedAt: host.now(),
        stateStartedAt: 1_000,
        ...(turnCompletedAt === undefined ? {} : { turnCompletedAt }),
        mainAgent: { state: lead, stateStartedAt: host.now() }
      })
      host.push.observe({ kind: 'observed', paneKey: pane, workspace, phase: 'working', at: 0 })
    }
    working('a', undefined, 'working')
    working('b', 2_000, 'working')
    host.advance(5_000)
    working('b', 4_000, 'done')
    host.advance(5_000)
    expect(host.sent.map((event) => event.source)).toEqual([
      'agent-task-complete',
      'agent-task-complete'
    ])
  })

  it("still pushes the person's finish when a quiet wakeup runs inside its quiet window", () => {
    const host = windowlessHost()
    const pane = 'tab-1:leaf-1'
    const turn = { paneKey: pane, agentType: 'claude', connectionId: null, prompt: 'go' } as const
    host.hookRows.set(pane, {
      ...turn,
      state: 'working',
      receivedAt: host.now(),
      stateStartedAt: host.now()
    })
    host.push.observe({
      kind: 'observed',
      paneKey: pane,
      workspace,
      phase: 'working',
      at: host.now()
    })
    host.hookRows.set(pane, {
      ...turn,
      state: 'done',
      receivedAt: host.now(),
      stateStartedAt: host.now()
    })
    host.moved(pane, 'done', 'turn-finished')
    host.advance(100)
    const wakeup = { state: 'working', taskWakeup: true, stateStartedAt: host.now() } as const
    host.hookRows.set(pane, {
      ...turn,
      state: 'working',
      receivedAt: host.now(),
      stateStartedAt: host.now(),
      mainAgent: wakeup
    })
    host.push.observe({
      kind: 'moved',
      paneKey: pane,
      workspace,
      from: 'done',
      to: 'working',
      at: host.now(),
      transition: 'prompt-submitted'
    })
    host.advance(100)
    host.hookRows.set(pane, {
      ...turn,
      state: 'done',
      receivedAt: host.now(),
      stateStartedAt: host.now(),
      mainAgent: { ...wakeup, state: 'done' }
    })
    host.moved(pane, 'done', 'turn-finished')
    host.advance(5_000)
    expect(host.sent.map((event) => event.source)).toEqual(['agent-task-complete'])
  })

  it('pushes a finish decided under a window that closes inside its quiet window, labelled as decided', () => {
    let windowOpen = true
    let label = 'feature'
    const host = windowlessHost({}, { hasWindow: () => windowOpen, worktreeLabel: () => label })
    const pane = 'tab-1:leaf-1'
    const turn = { paneKey: pane, agentType: 'claude', connectionId: null, prompt: 'go' } as const
    host.hookRows.set(pane, { ...turn, state: 'working', receivedAt: 1, stateStartedAt: 1 })
    host.push.observe({ kind: 'observed', paneKey: pane, workspace, phase: 'working', at: 1 })
    host.hookRows.set(pane, { ...turn, state: 'done', receivedAt: 2, stateStartedAt: 2 })
    host.moved(pane, 'done', 'turn-finished')
    host.advance(500)
    windowOpen = false
    label = 'renamed later'
    host.advance(1_000)
    expect(host.sent.map((event) => [event.source, event.paneKey])).toEqual([
      ['agent-task-complete', pane]
    ])
    const text = `${host.sent[0]?.title} ${host.sent[0]?.body}`
    expect(text).toContain('feature')
    expect(text).not.toContain('renamed later')
  })
})
