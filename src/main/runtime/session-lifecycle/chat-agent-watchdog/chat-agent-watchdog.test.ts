import { describe, expect, it } from 'vitest'
import { ChatAgentWatchdog } from './chat-agent-watchdog'
import { REPLACED_TERMINAL_EXIT_MS } from './replaced-chat-terminal-shells'
import type { ChatAgentWatchdogPane, ChatAgentWatchdogRecord } from './chat-agent-watchdog-types'

describe('ChatAgentWatchdog after Orca and its terminals restarted', () => {
  it('resumes the saved session with its launch recipe once the replaced terminal shows only a shell', async () => {
    let now = 1_000_000
    const timers: (() => void)[] = []
    const restarts: { sessionId: string | null; agentArgs?: string }[] = []
    const pane: ChatAgentWatchdogPane = {
      paneKey: 'tab-1:leaf-1',
      ptyId: 'pty-after-restart',
      agent: 'claude',
      sessionId: null
    }
    const watchdog = new ChatAgentWatchdog({
      listChatPanes: () => [pane],
      readForeground: async () => 'shell',
      readOomKill: async () => false,
      restart: async (_pane, record) => {
        restarts.push({
          sessionId: record.state.sessionId,
          agentArgs: record.launchConfig?.agentArgs
        })
        return { ok: true }
      },
      autoRestartEnabled: () => true,
      save: () => {},
      publish: () => {},
      now: () => now,
      schedule: (run) => {
        timers.push(run)
        return () => {}
      }
    })
    const saved: ChatAgentWatchdogRecord = {
      seenPtyId: 'pty-killed-with-orca',
      launchConfig: { agentArgs: '--model opus', agentEnv: {} },
      state: { phase: 'running', agent: 'claude', sessionId: 'session-1', attempts: [] }
    }
    watchdog.restore([[pane.paneKey, saved]])

    await watchdog.tick()
    expect(watchdog.recordOf(pane.paneKey)?.state.phase).toBe('running')

    now += REPLACED_TERMINAL_EXIT_MS
    await watchdog.tick()
    expect(watchdog.recordOf(pane.paneKey)?.state.phase).toBe('restarting')
    expect(watchdog.isAgentGone(pane.paneKey)).toBe(true)

    for (const run of timers.splice(0)) {
      run()
    }
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(restarts).toEqual([{ sessionId: 'session-1', agentArgs: '--model opus' }])
  })
})

describe('ChatAgentWatchdog Stop retrying', () => {
  it('keeps a stop made while a resume is in flight: its failure schedules no further resume', async () => {
    const timers: (() => void)[] = []
    let failRestart: () => void = () => {}
    const pane: ChatAgentWatchdogPane = {
      paneKey: 'tab-1:leaf-1',
      ptyId: 'pty-1',
      agent: 'claude',
      sessionId: 'session-1'
    }
    const watchdog = new ChatAgentWatchdog({
      listChatPanes: () => [pane],
      readForeground: async () => 'shell',
      readOomKill: async () => false,
      restart: () =>
        new Promise((resolve) => {
          failRestart = () => resolve({ ok: false, reason: 'failed' })
        }),
      autoRestartEnabled: () => true,
      save: () => {},
      publish: () => {},
      now: () => 1_000_000,
      schedule: (run) => {
        timers.push(run)
        return () => {}
      }
    })
    watchdog.restore([
      [
        pane.paneKey,
        {
          seenPtyId: pane.ptyId,
          state: { phase: 'restarting', agent: 'claude', sessionId: 'session-1', attempts: [] }
        }
      ]
    ])
    await watchdog.tick()
    timers.splice(0).forEach((run) => run())
    await new Promise((resolve) => setTimeout(resolve, 0))

    watchdog.cancelRestart(pane.paneKey)
    failRestart()
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(watchdog.recordOf(pane.paneKey)?.state.phase).toBe('gave-up')
    expect(timers).toEqual([])
  })
})

describe('ChatAgentWatchdog foreground reads across an exit', () => {
  it('does not let an agent read that predates a clean /exit erase it into a resumed crash', async () => {
    const reads: ((foreground: 'agent' | 'shell') => void)[] = []
    const pane: ChatAgentWatchdogPane = {
      paneKey: 'tab-1:leaf-1',
      ptyId: 'pty-1',
      agent: 'claude',
      sessionId: 'session-1'
    }
    const watchdog = new ChatAgentWatchdog({
      listChatPanes: () => [pane],
      readForeground: () => new Promise((resolve) => reads.push(resolve)),
      readOomKill: async () => false,
      restart: async () => ({ ok: true }),
      autoRestartEnabled: () => true,
      save: () => {},
      publish: () => {},
      now: () => 1_000_000,
      schedule: () => () => {}
    })
    watchdog.restore([
      [
        pane.paneKey,
        {
          seenPtyId: pane.ptyId,
          state: { phase: 'running', agent: 'claude', sessionId: 'session-1', attempts: [] }
        }
      ]
    ])
    const staleRead = watchdog.confirmGone(pane)
    watchdog.noteCommandFinished(pane.ptyId, 0)
    reads.shift()!('agent')
    await staleRead

    const freshRead = watchdog.confirmGone(pane)
    reads.shift()!('shell')
    expect(await freshRead).toBe(true)

    const { state } = watchdog.recordOf(pane.paneKey)!
    expect(state.phase).toBe('exited')
    expect(state.exit?.exitCode).toBe(0)
  })
})
