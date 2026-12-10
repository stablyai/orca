import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { rowShareRef } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-slice'
import { retireTerminalSurfaceFromPersistence } from '../../../runtime/terminal/surface/mobile-session-terminal-persistence-retirement'
import type { RetiredTerminalSurface } from '../../../runtime/terminal/surface/mobile-session-terminal-retirement'
import {
  closeTestStores,
  createStore,
  readPersistedStateJson,
  testState
} from '../../persistence-test-harness'
import {
  addTerminal,
  fleet,
  key,
  leaf
} from '../../terminal-topology/pane-admission/pane-admission-slice.test-fixture'

const HOSTS = ['local', 'ssh:host-1'] as const

function seed(): WorkspaceSessionState {
  const session = fleet()
  addTerminal(session, key(40), 't40', [leaf(40), leaf(140)])
  session.tabsByWorktree[key(40)]![0]!.ptyId = 'pty-40'
  session.terminalLayoutsByTabId.t40!.ptyIdsByLeafId = {
    [leaf(40)]: 'pty-40',
    [leaf(140)]: 'pty-140'
  }
  session.terminalPtyIncarnationsByPaneKey = {
    ...session.terminalPtyIncarnationsByPaneKey,
    [`t40:${leaf(40)}`]: 'inc-40',
    [`t40:${leaf(140)}`]: 'inc-140'
  }
  session.remoteSessionIdsByTabId = { t40: 'pty-40' }
  session.activeTabIdByWorktree = { ...session.activeTabIdByWorktree, [key(40)]: 't40' }
  addTerminal(session, key(41), 't41', [leaf(41)])
  session.tabsByWorktree[key(41)]![0]!.ptyId = 'pty-41'
  session.terminalLayoutsByTabId.t41!.ptyIdsByLeafId = { [leaf(41)]: 'pty-41' }
  addTerminal(session, key(41), 't42', [leaf(42)])
  session.terminalTopologyRevisionByRepoId = { 'repo-1': 3 }
  session.closedTerminalTabTombstonesByTabId = {
    'closed-tab': { closedAt: 1_700_000_000_000, worktreeId: key(5) }
  }
  return session
}

const surface = (
  worktreeId: string,
  parentTabId: string,
  leafId: string,
  ptyId: string,
  incarnationId?: string
): RetiredTerminalSurface => ({ worktreeId, parentTabId, leafId, ptyId, incarnationId })

const EXITS: RetiredTerminalSurface[] = [
  // A split pane's terminal: its pane goes, the tab keeps its sibling.
  surface(key(40), 't40', leaf(40), 'pty-40', 'inc-40'),
  // An older incarnation's exit retires nothing.
  surface(key(40), 't40', leaf(140), 'pty-140', 'stale'),
  // A one-pane tab's terminal: the tab goes and its workspace selection moves on.
  surface(key(41), 't41', leaf(41), 'pty-41'),
  // A pane no layout holds: only its records are retired.
  surface(key(3), 't3', leaf(903), 'pty-gone'),
  surface(key(40), 't40', leaf(140), 'pty-140', 'inc-140')
]

type Write = 'whole' | 'retirement'

async function run(write: Write): Promise<{ live: unknown[]; reloaded: unknown[] }> {
  testState.dir = mkdtempSync(join(tmpdir(), `orca-retire-${write}-`))
  const store = createStore()
  for (const host of HOSTS) {
    store.setWorkspaceSession(seed(), host)
  }
  const live: unknown[] = []
  for (const exit of EXITS) {
    for (const host of HOSTS) {
      const written = {
        workspaces: new Set([exit.worktreeId]),
        refs: new Set([rowShareRef(exit.parentTabId)])
      }
      const retire = (session: WorkspaceSessionState): WorkspaceSessionState =>
        retireTerminalSurfaceFromPersistence(session, exit)
      if (write === 'retirement') {
        store.retireTerminalSurfaceRows(retire, written, host)
      } else {
        const current = store.getWorkspaceSession(host)
        const next = retire(current)
        if (next !== current) {
          store.setWorkspaceSession(next, host, written)
        }
      }
      live.push(structuredClone(store.getWorkspaceSession(host)))
    }
  }
  store.flushOrThrow()
  const saved = JSON.parse(readPersistedStateJson())
  return {
    live: JSON.parse(JSON.stringify(live)),
    reloaded: [saved.workspaceSession, saved.workspaceSessionsByHostId[HOSTS[1]]]
  }
}

describe('retireTerminalSurfaceRows', () => {
  const dirs: string[] = []
  afterEach(async () => {
    await closeTestStores()
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('stores and saves what a whole-session write of the same retirement does', async () => {
    const whole = await run('whole')
    dirs.push(testState.dir)
    await closeTestStores()
    const retirement = await run('retirement')
    dirs.push(testState.dir)

    expect(retirement.live).toEqual(whole.live)
    expect(retirement.reloaded).toEqual(whole.reloaded)
    expect(whole.reloaded).toEqual(whole.live.slice(-HOSTS.length))
    // The cases above changed the session; a no-op parity would prove nothing.
    expect(whole.live[0]).not.toEqual(whole.live.at(-1))
  })
})
