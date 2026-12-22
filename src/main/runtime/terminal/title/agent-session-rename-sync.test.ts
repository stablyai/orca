import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AgentSessionRenameSync,
  type AgentSessionRenameReadiness
} from './agent-session-rename-sync'
import type { AgentSessionRenamePane } from './agent-session-rename-writes'

const TAB = 'tab-1'
const PANE = `${TAB}:leaf-1`
const CLEAR = '<clear>'

function agentPane(agent: string, overrides: Partial<AgentSessionRenamePane> = {}) {
  return { paneKey: PANE, agent, sessionId: 's1', readsComposer: true, ...overrides }
}

type World = {
  enabled: boolean
  panes: AgentSessionRenamePane[]
  readiness: AgentSessionRenameReadiness
  composer: string | null
  typing: boolean
  typedMark: number
  /** What reached the PTY, in order. */
  writes: string[]
  refuseKey: string | null
  refuseEnter: boolean
  /** Runs after the check before a pasted command's Enter, before Enter is written. */
  beforeEnter: () => void
  /** Another Orca prompt holding the pane's write slot, until it settles. */
  slot: Promise<void> | null
  rechecks: { run: () => void; delayMs: number }[]
  afterWrite: (written: string) => void
  /** How long the TUI takes to show what reached it. */
  echoMs: number
}

/** A fake agent TUI: its composer echoes what Orca writes, and Enter submits and clears it. */
function harness(pane: AgentSessionRenamePane | AgentSessionRenamePane[]) {
  const world: World = {
    enabled: true,
    panes: Array.isArray(pane) ? pane : [pane],
    readiness: 'ready',
    composer: '',
    typing: false,
    typedMark: 0,
    writes: [],
    refuseKey: null,
    refuseEnter: false,
    beforeEnter: () => {},
    slot: null,
    rechecks: [],
    afterWrite: () => {},
    echoMs: 0
  }
  const write = (data: string): void => {
    world.writes.push(data)
    const echo = (): void => {
      world.composer = data === '\r' || data === CLEAR ? '' : `${world.composer ?? ''}${data}`
    }
    if (world.echoMs > 0) {
      setTimeout(echo, world.echoMs)
    } else {
      echo()
    }
    world.afterWrite(data)
  }
  const userTypes = (text: string): void => {
    world.composer = `${world.composer ?? ''}${text}`
    world.typing = true
    world.typedMark += 1
  }
  const sync = new AgentSessionRenameSync({
    isEnabled: () => world.enabled,
    listTabAgentPanes: (tabId) => (tabId === TAB ? world.panes : []),
    readReadiness: async () => world.readiness,
    readComposer: async () => world.composer,
    isUserTyping: () => world.typing,
    readTypedInputMark: () => world.typedMark,
    openWriter: () => ({
      paste: async (text, beforeWrite) => {
        await beforeWrite('paste')
        write(text)
        await beforeWrite('enter')
        world.beforeEnter()
        if (world.refuseEnter) {
          throw new Error('terminal_not_writable')
        }
        write('\r')
        return 'submitted'
      },
      typeKey: async (key) => {
        if (key === world.refuseKey) {
          world.refuseKey = null
          return false
        }
        write(key)
        return true
      },
      exclusive: async (run) => {
        await world.slot
        return run()
      },
      clear: async () => write(CLEAR),
      close: () => {}
    }),
    scheduleRecheck: (run, delayMs) => {
      const recheck = { run, delayMs }
      world.rechecks.push(recheck)
      return () => {
        world.rechecks = world.rechecks.filter((entry) => entry !== recheck)
      }
    }
  })
  /** Runs the rechecks due within `ms`, as that much quiet time would. */
  const recheck = async (ms = Number.POSITIVE_INFINITY): Promise<void> => {
    const due = world.rechecks.filter((entry) => entry.delayMs <= ms)
    world.rechecks = world.rechecks.filter((entry) => entry.delayMs > ms)
    for (const entry of due) {
      entry.run()
    }
    await vi.runAllTimersAsync()
  }
  return { world, sync, recheck, userTypes }
}

const typedKeys = (text: string): string[] => [...text, '\r']

describe('AgentSessionRenameSync', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it("pastes the rename once into the tab's sole idle agent", async () => {
    const { world, sync } = harness(agentPane('claude'))
    sync.tabRenamed(TAB, 'Fix login')
    await vi.runAllTimersAsync()
    expect(world.writes).toEqual(['/rename Fix login', '\r'])
  })

  it('keeps one delivery when a second path reports the same rename mid-delivery', async () => {
    const { world, sync } = harness(agentPane('claude'))
    world.afterWrite = (written) => {
      if (written === '/rename Fix login' && world.writes.length === 1) {
        sync.tabRenamed(TAB, 'Fix login')
      }
    }
    sync.tabRenamed(TAB, 'Fix login')
    await vi.runAllTimersAsync()
    expect(world.writes).toEqual(['/rename Fix login', '\r'])
  })

  it('types one key per write for codex', async () => {
    const { world, sync } = harness(agentPane('codex'))
    sync.tabRenamed(TAB, 'Fix')
    await vi.runAllTimersAsync()
    expect(world.writes).toEqual(typedKeys('/rename Fix'))
  })

  it('presses Enter only once a slow composer shows the whole command', async () => {
    const { world, sync } = harness(agentPane('codex'))
    world.echoMs = 30
    let composerAtEnter: string | null = null
    world.afterWrite = (written) => {
      if (written === '\r') {
        composerAtEnter = world.composer
      }
    }
    sync.tabRenamed(TAB, 'Fix')
    await vi.runAllTimersAsync()
    expect(composerAtEnter).toBe('/rename Fix')
  })

  it('names no agent in a tab with none or with two', async () => {
    const empty = harness([])
    empty.sync.tabRenamed(TAB, 'Fix login')
    const split = harness([agentPane('claude'), agentPane('codex', { paneKey: `${TAB}:leaf-2` })])
    split.sync.tabRenamed(TAB, 'Fix login')
    await vi.runAllTimersAsync()
    expect([empty.world.writes, split.world.writes, split.world.rechecks]).toEqual([[], [], []])
  })

  it('sends only the newest name once the busy agent turns idle', async () => {
    const { world, sync } = harness(agentPane('claude'))
    world.readiness = 'held'
    sync.tabRenamed(TAB, 'First')
    sync.tabRenamed(TAB, 'Second')
    await vi.runAllTimersAsync()
    world.readiness = 'ready'
    sync.paneChanged(PANE)
    await vi.runAllTimersAsync()
    expect(world.writes).toEqual(['/rename Second', '\r'])
  })

  it('retries soon after a busy turn ends, however many hook events the turn had', async () => {
    const { world, sync, recheck } = harness(agentPane('claude'))
    world.readiness = 'held'
    sync.tabRenamed(TAB, 'Fix login')
    await vi.runAllTimersAsync()
    for (let event = 0; event < 5; event += 1) {
      sync.paneChanged(PANE)
      await vi.runAllTimersAsync()
    }
    world.readiness = 'ready'
    await recheck(5_000)
    expect(world.writes).toEqual(['/rename Fix login', '\r'])
  })

  it("waits out the user's draft and sends once the composer is empty", async () => {
    const { world, sync, recheck } = harness(agentPane('claude'))
    world.composer = 'half a thought'
    sync.tabRenamed(TAB, 'Fix login')
    await vi.runAllTimersAsync()
    expect(world.writes).toEqual([])
    world.composer = ''
    await recheck()
    expect(world.writes).toEqual(['/rename Fix login', '\r'])
  })

  it('holds on an unreadable composer only for agents Orca can read', async () => {
    const read = harness(agentPane('claude'))
    read.world.composer = null
    read.sync.tabRenamed(TAB, 'Fix login')
    const unread = harness(agentPane('kimi', { readsComposer: false }))
    unread.world.composer = null
    unread.sync.tabRenamed(TAB, 'Fix login')
    await vi.runAllTimersAsync()
    expect(read.world.writes).toEqual([])
    expect(unread.world.writes).toEqual(['/title Fix login', '\r'])
  })

  it('leaves what the user typed into a half-typed command, and retries once they clear it', async () => {
    const { world, sync, recheck, userTypes } = harness(agentPane('codex'))
    world.afterWrite = (written) => {
      if (written === 'e' && world.writes.length === 3) {
        userTypes('x')
      }
    }
    sync.tabRenamed(TAB, 'Fix')
    await vi.runAllTimersAsync()
    expect([world.writes, world.composer]).toEqual([['/', 'r', 'e'], '/rex'])
    world.composer = ''
    world.typing = false
    await recheck()
    expect(world.writes).toEqual(['/', 'r', 'e', ...typedKeys('/rename Fix')])
  })

  it('never presses Enter over input the user typed after the paste', async () => {
    const { world, sync, userTypes } = harness(agentPane('claude'))
    world.afterWrite = (written) => {
      if (written === '/rename Fix login') {
        userTypes('x')
      }
    }
    sync.tabRenamed(TAB, 'Fix login')
    await vi.runAllTimersAsync()
    expect([world.writes, world.composer]).toEqual([['/rename Fix login'], '/rename Fix loginx'])
  })

  it('clears its own half-typed command when the terminal refuses a key, then sends it again', async () => {
    const { world, sync, recheck } = harness(agentPane('codex'))
    world.refuseKey = 'n'
    sync.tabRenamed(TAB, 'Fix')
    await vi.runAllTimersAsync()
    expect([world.writes, world.composer]).toEqual([['/', 'r', 'e', CLEAR], ''])
    await recheck()
    expect(world.writes).toEqual(['/', 'r', 'e', CLEAR, ...typedKeys('/rename Fix')])
  })

  it('collapses a second route of the same rename, but not a later rename or a new session', async () => {
    const { world, sync } = harness(agentPane('claude'))
    const sent = ['/rename Fix login', '\r']
    sync.tabRenamed(TAB, 'Fix login')
    await vi.runAllTimersAsync()
    sync.tabRenamed(TAB, 'Fix login')
    await vi.runAllTimersAsync()
    expect(world.writes).toEqual(sent)
    await vi.advanceTimersByTimeAsync(10_000)
    sync.tabRenamed(TAB, 'Fix login')
    await vi.runAllTimersAsync()
    world.panes = [agentPane('claude', { sessionId: 's2' })]
    sync.tabRenamed(TAB, 'Fix login')
    await vi.runAllTimersAsync()
    expect(world.writes).toEqual([...sent, ...sent, ...sent])
  })

  it('sends a repeated name to the session the pane switched to while it waited', async () => {
    const { world, sync } = harness(agentPane('claude'))
    world.readiness = 'held'
    sync.tabRenamed(TAB, 'Fix login')
    await vi.runAllTimersAsync()
    world.panes = [agentPane('claude', { sessionId: 's2' })]
    sync.tabRenamed(TAB, 'Fix login')
    await vi.runAllTimersAsync()
    world.readiness = 'ready'
    sync.paneChanged(PANE)
    await vi.runAllTimersAsync()
    expect(world.writes).toEqual(['/rename Fix login', '\r'])
  })

  it('types nothing when the agent turned busy while another prompt held the pane', async () => {
    const { world, sync } = harness(agentPane('codex'))
    const slot = Promise.withResolvers<void>()
    world.slot = slot.promise
    sync.tabRenamed(TAB, 'Fix')
    await vi.runAllTimersAsync()
    world.readiness = 'held'
    slot.resolve()
    await vi.runAllTimersAsync()
    expect(world.writes).toEqual([])
  })

  it('clears its own paste when Enter is refused, but never text the user mixed in', async () => {
    const own = harness(agentPane('claude'))
    own.world.refuseEnter = true
    own.sync.tabRenamed(TAB, 'Fix login')
    const mixed = harness(agentPane('claude'))
    mixed.world.refuseEnter = true
    mixed.world.beforeEnter = () => mixed.userTypes('x')
    mixed.sync.tabRenamed(TAB, 'Fix login')
    await vi.runAllTimersAsync()
    expect([own.world.writes, own.world.composer]).toEqual([['/rename Fix login', CLEAR], ''])
    expect([mixed.world.writes, mixed.world.composer]).toEqual([
      ['/rename Fix login'],
      '/rename Fix loginx'
    ])
  })

  it('sends a name renamed back to while another name is being sent', async () => {
    const { world, sync } = harness(agentPane('claude'))
    sync.tabRenamed(TAB, 'X')
    await vi.runAllTimersAsync()
    world.afterWrite = (written) => {
      if (written === '/rename Y') {
        sync.tabRenamed(TAB, 'X')
      }
    }
    sync.tabRenamed(TAB, 'Y')
    await vi.runAllTimersAsync()
    expect(world.writes).toEqual(['/rename X', '\r', '/rename Y', '\r', '/rename X', '\r'])
  })

  it('drops a pending rename when the pane moves to another session', async () => {
    const { world, sync } = harness(agentPane('claude'))
    world.readiness = 'held'
    sync.tabRenamed(TAB, 'Fix login')
    await vi.runAllTimersAsync()
    world.panes = [agentPane('claude', { sessionId: 's2' })]
    world.readiness = 'ready'
    sync.paneChanged(PANE)
    await vi.runAllTimersAsync()
    expect([world.writes, world.rechecks]).toEqual([[], []])
  })

  it('withdraws a held rename when the setting turns off or the name is cleared', async () => {
    const off = harness(agentPane('claude'))
    off.world.readiness = 'held'
    off.sync.tabRenamed(TAB, 'Fix login')
    const cleared = harness(agentPane('claude'))
    cleared.world.readiness = 'held'
    cleared.sync.tabRenamed(TAB, 'Fix login')
    await vi.runAllTimersAsync()
    off.world.enabled = false
    off.sync.settingChanged()
    off.world.enabled = true
    cleared.sync.tabRenamed(TAB, null)
    for (const { world, sync } of [off, cleared]) {
      world.readiness = 'ready'
      sync.paneChanged(PANE)
    }
    await vi.runAllTimersAsync()
    expect([off.world.writes, cleared.world.writes]).toEqual([[], []])
  })
})
