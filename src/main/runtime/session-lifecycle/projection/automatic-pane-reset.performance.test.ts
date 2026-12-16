import { expect, it } from 'vitest'
import type {
  AutomaticSwitchTerminalAdapter,
  AutomaticSwitchTerminalPane
} from '../../../providers/accounts/automatic-switch-adapter'
import { TerminalIdentitySource } from '../../terminal/identity/terminal-identity-source'
import { makePty } from '../../terminal/recovery/terminal-usage-limit.test-fixture'
import { AutomaticPaneMover } from './automatic-pane-move'

function host(count: number, versioned: boolean) {
  const source = new TerminalIdentitySource(() => {})
  const panes = new Map<string, AutomaticSwitchTerminalPane>()
  const create = (id: string, session = id) => {
    const pane: AutomaticSwitchTerminalPane = {
      agent: 'codex',
      paneKey: id,
      pty: source.createPty(makePty(id)),
      session: { key: 'session_id', id: session }
    }
    panes.set(id, pane)
    return pane
  }
  const initial = Array.from({ length: count }, (_, i) => create(String(i)))
  let visits = 0
  let externalSpawn: (() => void) | undefined
  const terminal: AutomaticSwitchTerminalAdapter = {
    agents: ['codex'],
    resumes: true,
    hostAccount: () => 'a',
    paneAccount: () => 'a',
    paneForKey: (key) => panes.get(key) ?? null,
    panes: async () => [...panes.values()],
    ptyIds: function* () {
      for (const id of source.ptys.keys()) {
        visits++
        yield id
      }
    },
    sessionRowPaneKeys: (session) => [session],
    ...(versioned && { ptyAddedVersion: source.ptyAddedVersion })
  }
  const mover = new AutomaticPaneMover({
    isSwitchingEnabled: () => true,
    phaseOf: () => 'done',
    restartRefusalBeforeStop: () => null,
    restartAgentPaneInPlace: async (id, _session, _current, beforeStop) => {
      externalSpawn?.()
      const pane = panes.get(id)!
      if ((versioned || externalSpawn) && !beforeStop(pane.pty)) {
        return { ok: false, reason: 'busy' }
      }
      // Stop admission for the wave precedes independent replacement completions.
      await Promise.resolve()
      source.removePty(id)
      const ptyId = `next-${id}`
      panes.set(id, { ...pane, pty: source.createPty(makePty(ptyId)) })
      return { ok: true, ptyId }
    }
  })
  return {
    move: (pane: AutomaticSwitchTerminalPane) =>
      mover.movePane('codex', terminal, pane, { allowSameAccount: true }),
    initial,
    create,
    reset: () => {
      visits = 0
    },
    visits: () => visits,
    spawnBeforeStop: (fn: () => void) => {
      externalSpawn = fn
    }
  }
}

it.each([
  [100, false],
  [500, false],
  [100, true],
  [500, true]
] as const)(
  'bounds the same-account holder census at W=%i with version=%s',
  async (count, versioned) => {
    const h = host(count, versioned)
    expect((await h.move(h.initial[0])).moved).toBe(true)
    h.reset()
    const wave = await Promise.all(h.initial.slice(1).map(h.move))
    expect(wave.every(({ moved }) => moved)).toBe(true)
    expect(h.visits()).toBe(versioned ? 0 : count)
  }
)

it.each([false, true])(
  'refuses a shared session added during restart preparation (version=%s)',
  async (versioned) => {
    const h = host(3, versioned)
    expect((await h.move(h.initial[0])).moved).toBe(true)
    h.spawnBeforeStop(() => h.create('external', '1'))
    expect(await h.move(h.initial[1])).toEqual({ moved: false, reason: 'busy' })
    expect(await h.move(h.initial[1])).toEqual({ moved: false, reason: 'shared_session' })
  }
)
