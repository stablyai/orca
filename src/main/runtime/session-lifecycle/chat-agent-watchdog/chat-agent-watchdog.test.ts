import { describe, expect, it, vi } from 'vitest'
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

describe('ChatAgentWatchdog while the agent is suspended', () => {
  it('refuses a chat send while a Ctrl+Z hold leaves the shell taking the typing, without recording an exit', async () => {
    const pane: ChatAgentWatchdogPane = {
      paneKey: 'tab-1:leaf-1',
      ptyId: 'pty-1',
      agent: 'claude',
      sessionId: 'session-1'
    }
    const watchdog = new ChatAgentWatchdog({
      listChatPanes: () => [pane],
      readForeground: async () => 'unknown',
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
          seenPtyId: 'pty-1',
          state: { phase: 'running', agent: 'claude', sessionId: 'session-1', attempts: [] }
        }
      ]
    ])
    watchdog.noteCommandFinished('pty-1', 148)

    expect(await watchdog.confirmGone(pane)).toBe(true)
    expect(watchdog.recordOf(pane.paneKey)?.state.phase).toBe('running')
  })
})

describe('ChatAgentWatchdog when the user stops retrying', () => {
  it('never dispatches an attempt whose foreground read the cancel landed during', async () => {
    const timers: (() => void)[] = []
    let restarts = 0
    let releaseRead = (_foreground: 'shell'): void => {}
    const pane: ChatAgentWatchdogPane = {
      paneKey: 'tab-1:leaf-1',
      ptyId: 'pty-1',
      agent: 'claude',
      sessionId: null
    }
    const watchdog = new ChatAgentWatchdog({
      listChatPanes: () => [pane],
      readForeground: () => new Promise((resolve) => (releaseRead = resolve)),
      readOomKill: async () => false,
      restart: async () => {
        restarts += 1
        return { ok: true }
      },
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
          state: { phase: 'restarting', agent: 'claude', sessionId: 'session-1', attempts: [] },
          launchConfig: undefined
        }
      ]
    ])
    // The tick finds the pending resume and schedules it; the timer then starts the attempt's read.
    const tick = watchdog.tick()
    releaseRead('shell')
    await tick
    timers.splice(0).forEach((run) => run())
    watchdog.cancelRestart(pane.paneKey)
    releaseRead('shell')
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(restarts).toBe(0)
    expect(watchdog.recordOf(pane.paneKey)?.state.phase).toBe('gave-up')
  })
})

describe('ChatAgentWatchdog when the user stops retrying after dispatch', () => {
  it('withdraws the attempt at its stop, saves that at once, and never retries it', async () => {
    const timers: (() => void)[] = []
    let savedPhase: string | undefined
    let releaseStop = (): void => {}
    let wantedAtStop: boolean | null = null
    const pane: ChatAgentWatchdogPane = {
      paneKey: 'tab-1:leaf-1',
      ptyId: 'pty-1',
      agent: 'claude',
      sessionId: null
    }
    const watchdog = new ChatAgentWatchdog({
      listChatPanes: () => [pane],
      readForeground: async () => 'shell',
      readOomKill: async () => false,
      restart: async (_pane, _record, stillWanted) => {
        await new Promise<void>((resolve) => (releaseStop = resolve))
        wantedAtStop = stillWanted()
        return wantedAtStop ? { ok: true } : { ok: false, reason: 'failed' }
      },
      autoRestartEnabled: () => true,
      save: (records) => {
        savedPhase = records.get(pane.paneKey)?.state.phase
      },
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
    // A host stopped before the attempt settles restores this record: it must not hold a pending resume.
    expect(savedPhase).toBe('gave-up')
    releaseStop()
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(wantedAtStop).toBe(false)
    expect(watchdog.recordOf(pane.paneKey)?.state.phase).toBe('gave-up')
    expect(timers).toHaveLength(0)
  })
})

describe('ChatAgentWatchdog when a stopped agent ends', () => {
  it.each([
    // `kill -KILL %1` succeeds with 0; the hook server then proves the stopped agent gone.
    { how: 'killed while stopped', provenAtFinishRead: false },
    // `fg`, then the agent quits before any read saw it in front: the finish's read probes its process gone.
    { how: 'brought back with fg and exited before any read', provenAtFinishRead: true }
  ])(
    'records it $how as deliberate, with no code of its own, and never restarts it',
    async ({ provenAtFinishRead }) => {
      const timers: (() => void)[] = []
      let restarts = 0
      const pane: ChatAgentWatchdogPane = {
        paneKey: 'tab-1:leaf-1',
        ptyId: 'pty-1',
        agent: 'claude',
        sessionId: null
      }
      const watchdog: ChatAgentWatchdog = new ChatAgentWatchdog({
        listChatPanes: () => [pane],
        readForeground: async (ptyId) => {
          if (provenAtFinishRead) {
            watchdog.finishes.endSuspension(ptyId, 1_000_000)
          }
          return 'shell'
        },
        readOomKill: async () => false,
        restart: async () => {
          restarts += 1
          return { ok: true }
        },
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
            state: { phase: 'running', agent: 'claude', sessionId: 'session-1', attempts: [] }
          }
        ]
      ])
      watchdog.noteCommandFinished(pane.ptyId, 148)
      watchdog.noteCommandFinished(pane.ptyId, 0)
      if (!provenAtFinishRead) {
        watchdog.finishes.endSuspension(pane.ptyId, 1_000_000)
      }
      timers.splice(0).forEach((run) => run())

      await vi.waitFor(() => expect(watchdog.recordOf(pane.paneKey)?.state.phase).toBe('exited'))
      expect(watchdog.recordOf(pane.paneKey)?.state.exit).toMatchObject({
        exitCode: null,
        cause: 'interrupted'
      })
      expect(timers).toHaveLength(0)
      expect(restarts).toBe(0)
    }
  )
})

describe('ChatAgentWatchdog when a chat send arrives after a manual restart', () => {
  it('lets the send reach an agent back in front, and refuses it once only the shell is left', async () => {
    let foreground: 'agent' | 'shell' = 'agent'
    const pane: ChatAgentWatchdogPane = {
      paneKey: 'tab-1:leaf-1',
      ptyId: 'pty-1',
      agent: 'claude',
      sessionId: null
    }
    const watchdog = new ChatAgentWatchdog({
      listChatPanes: () => [pane],
      readForeground: async () => foreground,
      readOomKill: async () => false,
      restart: async () => ({ ok: true }),
      autoRestartEnabled: () => false,
      save: () => {},
      publish: () => {},
      now: () => 1_000_000,
      schedule: () => () => {}
    })
    watchdog.restore([
      [
        pane.paneKey,
        {
          seenPtyId: 'pty-1',
          state: { phase: 'gave-up', agent: 'claude', sessionId: 'session-1', attempts: [] }
        }
      ]
    ])

    expect(await watchdog.confirmGone(pane)).toBe(false)
    expect(watchdog.isAgentGone(pane.paneKey)).toBe(false)

    foreground = 'shell'
    expect(await watchdog.confirmGone(pane)).toBe(true)
  })

  it('keeps a recorded exit while another program, not the agent, is in front', async () => {
    let exact: 'agent' | 'unknown' = 'unknown'
    const pane: ChatAgentWatchdogPane = {
      paneKey: 'tab-1:leaf-1',
      ptyId: 'pty-1',
      agent: 'claude',
      sessionId: null
    }
    const watchdog = new ChatAgentWatchdog({
      listChatPanes: () => [pane],
      readForeground: async () => 'agent',
      readExactForeground: async () => exact,
      readOomKill: async () => false,
      restart: async () => ({ ok: true }),
      autoRestartEnabled: () => false,
      save: () => {},
      publish: () => {},
      now: () => 1_000_000,
      schedule: () => () => {}
    })
    watchdog.restore([
      [
        pane.paneKey,
        {
          seenPtyId: 'pty-1',
          state: { phase: 'gave-up', agent: 'claude', sessionId: 'session-1', attempts: [] }
        }
      ]
    ])

    expect(await watchdog.confirmGone(pane)).toBe(true)
    await watchdog.tick()
    expect(watchdog.isAgentGone(pane.paneKey)).toBe(true)
    exact = 'agent'
    expect(await watchdog.confirmGone(pane)).toBe(false)
    expect(watchdog.isAgentGone(pane.paneKey)).toBe(false)
  })
})

describe('ChatAgentWatchdog when the heartbeat sees the shell before the finish', () => {
  it('keeps a quit whose exit 0 arrives just after the inferred kill stopped, and never restarts it', async () => {
    const timers: (() => void)[] = []
    let restarts = 0
    const pane: ChatAgentWatchdogPane = {
      paneKey: 'tab-1:leaf-1',
      ptyId: 'pty-1',
      agent: 'claude',
      sessionId: null
    }
    const watchdog = new ChatAgentWatchdog({
      listChatPanes: () => [pane],
      readForeground: async () => 'shell',
      readOomKill: async () => false,
      restart: async () => {
        restarts += 1
        return { ok: true }
      },
      autoRestartEnabled: () => true,
      save: () => {},
      publish: () => {},
      now: () => 1_000_000,
      schedule: (run) => {
        timers.push(run)
        return () => {
          timers.splice(timers.indexOf(run), 1)
        }
      }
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
    await watchdog.tick()
    expect(watchdog.recordOf(pane.paneKey)?.state.phase).toBe('restarting')

    watchdog.noteCommandFinished(pane.ptyId, 0)
    for (const run of timers.splice(0)) {
      run()
    }
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(watchdog.recordOf(pane.paneKey)?.state).toMatchObject({
      phase: 'exited',
      exit: { exitCode: 0, cause: 'clean' }
    })
    expect(restarts).toBe(0)
  })

  it('keeps the resume when a later shell command exits 0 just after the crashed agent finished', async () => {
    const timers: (() => void)[] = []
    const pane: ChatAgentWatchdogPane = {
      paneKey: 'tab-1:leaf-1',
      ptyId: 'pty-1',
      agent: 'claude',
      sessionId: null
    }
    const watchdog = new ChatAgentWatchdog({
      listChatPanes: () => [pane],
      readForeground: async () => 'shell',
      readOomKill: async () => false,
      restart: async () => ({ ok: true }),
      autoRestartEnabled: () => true,
      save: () => {},
      publish: () => {},
      now: () => 1_000_000,
      schedule: (run) => {
        timers.push(run)
        return () => {
          timers.splice(timers.indexOf(run), 1)
        }
      }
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
    await watchdog.tick()
    watchdog.noteCommandFinished(pane.ptyId, 137)
    watchdog.noteCommandFinished(pane.ptyId, 0)

    expect(watchdog.recordOf(pane.paneKey)?.state).toMatchObject({
      phase: 'restarting',
      exit: { cause: 'gone' }
    })
  })

  it('keeps a clean quit when a later shell command fails before the heartbeat confirms the exit', async () => {
    const pane: ChatAgentWatchdogPane = {
      paneKey: 'tab-1:leaf-1',
      ptyId: 'pty-1',
      agent: 'claude',
      sessionId: null
    }
    const watchdog = new ChatAgentWatchdog({
      listChatPanes: () => [pane],
      readForeground: async () => 'shell',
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
    watchdog.noteCommandFinished(pane.ptyId, 0)
    watchdog.noteCommandFinished(pane.ptyId, 1)
    await watchdog.tick()

    expect(watchdog.recordOf(pane.paneKey)?.state).toMatchObject({
      phase: 'exited',
      exit: { exitCode: 0, cause: 'clean' }
    })
  })
})

describe('ChatAgentWatchdog when the same session runs again before a finish is confirmed', () => {
  it('drops the earlier agent crash code instead of resuming the successor', async () => {
    const timers: (() => void)[] = []
    let foreground: 'agent' | 'shell' = 'shell'
    const pane: ChatAgentWatchdogPane = {
      paneKey: 'tab-1:leaf-1',
      ptyId: 'pty-1',
      agent: 'claude',
      sessionId: 'session-1'
    }
    const watchdog = new ChatAgentWatchdog({
      listChatPanes: () => [pane],
      readForeground: async () => foreground,
      readOomKill: async () => false,
      restart: async () => ({ ok: true }),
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
          state: { phase: 'running', agent: 'claude', sessionId: 'session-1', attempts: [] }
        }
      ]
    ])
    watchdog.noteCommandFinished(pane.ptyId, 137)
    // The user resumes the same session by hand; it exits before its own finish arrives.
    foreground = 'agent'
    await watchdog.tick()
    foreground = 'shell'
    for (const run of timers.splice(0)) {
      run()
    }
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(watchdog.recordOf(pane.paneKey)?.state.phase).toBe('running')
  })
})
