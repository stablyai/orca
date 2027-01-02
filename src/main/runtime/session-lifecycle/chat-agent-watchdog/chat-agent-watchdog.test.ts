import { describe, expect, it } from 'vitest'
import { ChatAgentWatchdog } from './chat-agent-watchdog'
import { chatAgentClientRestartCheck } from './chat-agent-client-restart'
import { PaneAgentClientRestarts } from '../projection/pane-agent-restart-for-client'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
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

  it('keeps a crash code when a shell command finishes before the exit is confirmed', async () => {
    const confirmations: (() => void)[] = []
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
      restart: async () => ({ ok: true }),
      autoRestartEnabled: () => true,
      save: () => {},
      publish: () => {},
      now: () => 1_000_000,
      schedule: (run) => {
        confirmations.push(run)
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
    watchdog.noteCommandFinished(pane.ptyId, 0)
    for (const run of confirmations.splice(0)) {
      run()
    }
    await new Promise((resolve) => setTimeout(resolve, 0))

    const { state } = watchdog.recordOf(pane.paneKey)!
    expect(state.exit?.exitCode).toBe(137)
    expect(state.phase).toBe('restarting')
  })

  it('drops a crash code once the same session runs again in that terminal before the code is confirmed', async () => {
    const confirmations: (() => void)[] = []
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
        confirmations.push(run)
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
    for (const run of confirmations.splice(0)) {
      run()
    }
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(watchdog.recordOf(pane.paneKey)?.state.phase).toBe('running')
  })
})

describe('ChatAgentWatchdog exit without a code', () => {
  it('offers rather than resumes an exit its own terminal reported no code for, which may be a /exit', async () => {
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

    expect(await watchdog.confirmGone(pane)).toBe(true)
    expect(watchdog.recordOf(pane.paneKey)?.state.phase).toBe('exited')
  })

  it('keeps a recorded exit while another program, not the agent, is in front', async () => {
    const pane: ChatAgentWatchdogPane = {
      paneKey: 'tab-1:leaf-1',
      ptyId: 'pty-1',
      agent: 'claude',
      sessionId: 'session-1'
    }
    let exact: 'agent' | 'unknown' = 'unknown'
    const watchdog = new ChatAgentWatchdog({
      listChatPanes: () => [pane],
      readForeground: async () => 'agent',
      readExactForeground: async () => exact,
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
          state: { phase: 'exited', agent: 'claude', sessionId: 'session-1', attempts: [] }
        }
      ]
    ])

    expect(await watchdog.confirmGone(pane)).toBe(true)
    await watchdog.tick()
    expect(watchdog.recordOf(pane.paneKey)?.state.phase).toBe('exited')
    exact = 'agent'
    expect(await watchdog.confirmGone(pane)).toBe(false)
    expect(watchdog.recordOf(pane.paneKey)?.state.phase).toBe('running')
  })
})

describe('ChatAgentWatchdog generation checks at the point of use', () => {
  const pane: ChatAgentWatchdogPane = {
    paneKey: 'tab-1:leaf-1',
    ptyId: 'pty-1',
    agent: 'claude',
    sessionId: 'session-1'
  }
  const running: ChatAgentWatchdogRecord = {
    seenPtyId: pane.ptyId,
    state: { phase: 'running', agent: 'claude', sessionId: 'session-1', attempts: [] }
  }
  const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

  it('drops an agent read that a finish outdated after it resolved but before its caller resumed', async () => {
    const reads: ((foreground: 'agent' | 'shell') => void)[] = []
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
    watchdog.restore([[pane.paneKey, running]])
    const staleRead = watchdog.confirmGone(pane)
    reads.shift()!('agent')
    queueMicrotask(() => watchdog.noteCommandFinished(pane.ptyId, 0))
    await staleRead

    const freshRead = watchdog.confirmGone(pane)
    reads.shift()!('shell')
    expect(await freshRead).toBe(true)
    expect(watchdog.recordOf(pane.paneKey)?.state.exit?.cause).toBe('clean')
  })

  it('stops an automatic restart in flight when the user starts the agent by hand in the same terminal', async () => {
    let foreground: 'agent' | 'shell' = 'shell'
    const timers: (() => void)[] = []
    let stillCurrent: Promise<boolean> | undefined
    const watchdog = new ChatAgentWatchdog({
      listChatPanes: () => [pane],
      readForeground: async () => foreground,
      readOomKill: async () => false,
      restart: async (_pane, _record, guard) => {
        foreground = 'agent'
        stillCurrent = guard.stillCurrent()
        return (await stillCurrent) ? { ok: true } : { ok: false, reason: 'busy' }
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
      [pane.paneKey, { ...running, state: { ...running.state, phase: 'restarting' } }]
    ])
    await watchdog.tick()
    timers.splice(0).forEach((run) => run())
    await settle()

    expect(await stillCurrent).toBe(false)
    expect(watchdog.recordOf(pane.paneKey)?.state.phase).toBe('running')
    expect(timers).toEqual([])
  })

  it('never stops the terminal for an automatic restart when the last read cannot name its foreground', async () => {
    let foreground: 'unknown' | 'shell' = 'shell'
    const timers: (() => void)[] = []
    let stillCurrent: Promise<boolean> | undefined
    const watchdog = new ChatAgentWatchdog({
      listChatPanes: () => [pane],
      readForeground: async () => foreground,
      readOomKill: async () => false,
      restart: async (_pane, _record, guard) => {
        foreground = 'unknown'
        stillCurrent = guard.stillCurrent()
        return (await stillCurrent) ? { ok: true } : { ok: false, reason: 'busy' }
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
      [pane.paneKey, { ...running, state: { ...running.state, phase: 'restarting' } }]
    ])
    await watchdog.tick()
    timers.splice(0).forEach((run) => run())
    await settle()

    expect(await stillCurrent).toBe(false)
  })

  it('dispatches no automatic restart while another program than the agent holds the terminal', async () => {
    const timers: (() => void)[] = []
    let restarts = 0
    const watchdog = new ChatAgentWatchdog({
      listChatPanes: () => [pane],
      readForeground: async () => 'agent',
      readExactForeground: async () => 'unknown',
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
    const exit = { at: 1, exitCode: 137, cause: 'killed' as const, oom: false }
    watchdog.restore([
      [pane.paneKey, { ...running, state: { ...running.state, phase: 'restarting', exit } }]
    ])
    await watchdog.tick()
    timers.splice(0).forEach((run) => run())
    await settle()

    expect(restarts).toBe(0)
    expect(watchdog.recordOf(pane.paneKey)?.state).toMatchObject({ phase: 'restarting', exit })
  })

  it('records a relaunched agent the user exits before any heartbeat saw it, rather than relaunching it', async () => {
    const timers: (() => void)[] = []
    let foreground: 'agent' | 'shell' = 'shell'
    const successor = { ...pane, ptyId: 'pty-2' }
    let panes = [pane]
    const watchdog = new ChatAgentWatchdog({
      listChatPanes: () => panes,
      readForeground: async () => foreground,
      readOomKill: async () => false,
      restart: async () => {
        panes = [successor]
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
      [pane.paneKey, { ...running, state: { ...running.state, phase: 'restarting' } }]
    ])
    await watchdog.tick()
    timers.splice(0).forEach((run) => run())
    await settle()

    foreground = 'shell'
    watchdog.noteCommandFinished(successor.ptyId, 130)
    timers.splice(0).forEach((run) => run())
    await settle()

    const { state } = watchdog.recordOf(pane.paneKey)!
    expect(state.phase).toBe('exited')
    expect(state.exit?.cause).toBe('interrupted')
  })
})

describe('ChatAgentWatchdog resume in flight', () => {
  it('schedules no second resume while the first one is still reading the terminal', async () => {
    const timers: (() => void)[] = []
    const reads: ((foreground: 'shell') => void)[] = []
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
    const firstTick = watchdog.tick()
    reads.shift()?.('shell')
    await firstTick
    timers.splice(0).forEach((run) => run())
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(reads).toHaveLength(1)

    const secondTick = watchdog.tick()
    reads.pop()?.('shell')
    await secondTick
    expect(timers).toEqual([])
  })
})

describe('ChatAgentWatchdog after an incomplete terminal census', () => {
  it('keeps a restored chat it has not listed until a complete census, whatever started the heartbeat', async () => {
    let censusComplete = false
    const saves: string[][] = []
    const watchdog = new ChatAgentWatchdog({
      listChatPanes: () => [],
      censusComplete: () => censusComplete,
      readForeground: async () => 'shell',
      readOomKill: async () => false,
      restart: async () => ({ ok: true }),
      autoRestartEnabled: () => true,
      save: (records) => saves.push([...records.keys()]),
      publish: () => {},
      now: () => 1_000_000,
      schedule: () => () => {}
    })
    watchdog.restore([
      [
        'tab-1:leaf-1',
        {
          seenPtyId: 'pty-1',
          state: { phase: 'running', agent: 'claude', sessionId: 'session-1', attempts: [] }
        }
      ]
    ])

    for (let beat = 0; beat < 60; beat++) {
      await watchdog.tick()
    }
    expect(watchdog.recordOf('tab-1:leaf-1')).not.toBeNull()
    expect(saves).toEqual([])

    censusComplete = true
    for (let beat = 0; beat < 30; beat++) {
      await watchdog.tick()
    }
    expect(watchdog.recordOf('tab-1:leaf-1')).toBeNull()
    expect(saves).toEqual([[]])
  })
})

describe('ChatAgentWatchdog client restarts', () => {
  it('refuses a client restart once the agent is back, except a Resume of another session', async () => {
    let foreground: 'agent' | 'shell' = 'shell'
    const pane: ChatAgentWatchdogPane = {
      paneKey: 'tab-1:leaf-1',
      ptyId: 'pty-1',
      agent: 'claude',
      sessionId: 'session-2'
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
          state: { phase: 'exited', agent: 'claude', sessionId: 'session-1', attempts: [] }
        }
      ]
    ])
    expect((await chatAgentClientRestartCheck(watchdog, pane, null))()).toBeNull()

    foreground = 'agent'
    expect((await chatAgentClientRestartCheck(watchdog, pane, null))()).toBe('failed')
    expect((await chatAgentClientRestartCheck(watchdog, pane, 'session-2'))()).toBe('failed')
    expect((await chatAgentClientRestartCheck(watchdog, pane, 'session-1'))()).toBeNull()

    foreground = 'shell'
    watchdog.finishes.note('pty-1', 148, 1_000_000)
    expect((await chatAgentClientRestartCheck(watchdog, pane, 'session-1'))()).toBe('suspended')
  })

  it('refuses a client Start fresh when the agent comes back after the first read but before the stop', async () => {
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
          state: { phase: 'exited', agent: 'claude', sessionId: 'session-1', attempts: [] }
        }
      ]
    ])
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the client restart reads only these fields.
    const pty = { ptyId: 'pty-1', connected: true, worktreeId: 'wt-1' } as RuntimePtyWorktreeRecord
    let stopped = false
    const restarts = new PaneAgentClientRestarts({
      getLivePty: () => pty,
      paneKeyOf: () => pane.paneKey,
      statusRowsOf: () => [],
      savedSessionOf: () => undefined,
      refusalCheck: (_pty, sessionId) => chatAgentClientRestartCheck(watchdog, pane, sessionId),
      restart: async (_ptyId, _session, stillCurrent = () => true, beforeStop = () => true) => {
        // The user starts the agent again while the restart resolves its command and history.
        foreground = 'agent'
        if (!(await stillCurrent()) || !beforeStop(pty)) {
          return { ok: false, reason: 'busy' }
        }
        stopped = true
        return { ok: true, ptyId: 'pty-2' }
      }
    })

    const result = await restarts.restartOnHost('handle-1', {
      mode: 'fresh',
      agent: 'claude',
      sessionId: null,
      transcriptPath: null
    })

    expect(result).toEqual({ ok: false, reason: 'failed' })
    expect(stopped).toBe(false)
  })
})
