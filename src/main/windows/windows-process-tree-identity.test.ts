import { afterEach, describe, expect, it, vi } from 'vitest'
import type { IPty } from 'node-pty'
import { createDaemonPtySubprocessHandle } from '../daemon/pty-subprocess/subprocess-handle'
import * as foreground from '../providers/foreground/pty-confirmation'
import {
  clearPtyState,
  ptyLastRecognizedForeground,
  ptyPhysicalExits,
  ptyProcesses
} from '../providers/local-pty/local-pty-provider-state'
import {
  createPtyPhysicalExit,
  shutdownLocalPty
} from '../providers/local-pty/local-pty-termination'
import { terminatePtyJob } from './windows-pty-job'
import type { WindowsProcessIdentityRow } from './windows-process-table'

const table = vi.hoisted(
  (): { rows: WindowsProcessIdentityRow[] | null; terminateCalls: [number, number][] } => ({
    rows: [],
    terminateCalls: []
  })
)

vi.mock('./windows-process-table', () => ({
  readWindowsProcessCreationTime: (pid: number) =>
    table.rows?.find((row) => row.pid === pid)?.creationTimeMs ?? null,
  windowsProcessTreeAddon: () => ({
    terminateProcessByIdentity: (pid: number, born: number) => {
      table.terminateCalls.push([pid, born])
      return table.rows?.some((row) => row.pid === pid && row.creationTimeMs === born) ?? false
    }
  }),
  readWindowsProcessTableFresh: async () =>
    table.rows?.map((row) => ({ command: 'node.exe', ...row })),
  readWindowsProcessIdentityTableFresh: async () => {
    if (!table.rows) {
      throw new Error('unreadable')
    }
    return table.rows
  }
}))

import {
  snapshotWindowsProcessTree,
  snapshotWindowsProcessTreeByIdentity,
  verdictForWindowsProcessTreeRows,
  windowsProcessDescendants
} from './windows-process-tree-identity'
import { expandWindowsProcessTreeMembers } from './windows-process-tree-expansion'

const ROOT = { pid: 10, born: 1_000 }
const row = (pid: number, ppid: number, creationTimeMs?: number): WindowsProcessIdentityRow => ({
  pid,
  ppid,
  name: 'p.exe',
  ...(creationTimeMs === undefined ? {} : { creationTimeMs })
})

afterEach(() => {
  table.rows = []
  table.terminateCalls = []
  vi.restoreAllMocks()
})

it.each([true, false])(
  'reaps escaped agent commands only for the original PTY job (root present %s)',
  async (owned) => {
    table.rows = [row(10, 1, 1_000), row(11, 10, 1_001), row(12, 11, 1_002), row(13, 1, 1_003)]
    const proc = {
      pid: ROOT.pid,
      listOwnedProcessIdsAsync: async () => (owned ? [10, 11] : [11]),
      terminateOwnedTree: () => {
        // The job takes the shell and its child. The escaped command now has no live parent.
        table.rows = [row(12, 11, 1_002), row(13, 1, 1_003)]
        return 'terminated'
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the PTY's Windows job methods are used.
    expect(await terminatePtyJob(proc as unknown as IPty, true)).toBe('terminated')
    expect(table.terminateCalls).toEqual(owned ? [[12, 1_002]] : [])
  }
)

it.each([false, true])(
  'handles a plain shell with a typed foreground agent (%s)',
  async (typed) => {
    table.rows = [row(10, 1, 1_000), row(11, 10, 1_001), row(12, 11, 1_002)]
    const proc = {
      pid: ROOT.pid,
      process: 'powershell.exe',
      onExit: vi.fn(),
      onData: vi.fn(),
      listOwnedProcessIds: () => [10, 11],
      terminateOwnedTree: () => 'terminated'
    }
    const handle = createDaemonPtySubprocessHandle({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: scoped PTY with job membership and foreground identification.
      process: proc as unknown as IPty,
      shellPath: proc.process,
      spawnCwd: '.',
      env: {},
      startupCommandDeliveredInShellArgs: false,
      reportsChildExitStatus: false,
      sessionId: 'shell',
      isAgent: false,
      startupAgentRecognition: null
    })
    if (typed) {
      vi.spyOn(foreground, 'confirmFreshPtyForeground').mockResolvedValue({
        processName: 'claude',
        resolution: { available: true, processName: 'claude', processId: 11 }
      })
      expect(await handle.confirmForegroundProcess?.()).toBe('claude')
    }
    expect(await handle.terminateOwnedTree()).toBe('terminated')
    expect(table.terminateCalls).toEqual(typed ? [[12, 1_002]] : [])
  }
)

it.each([true, false])(
  'local typed agent cleanup respects immediate close (%s)',
  async (immediate) => {
    const id = 'local-shell'
    const platform = process.platform
    table.rows = [row(10, 1, 1_000), row(11, 10, 1_001), row(12, 11, 1_002)]
    const proc = {
      pid: ROOT.pid,
      listOwnedProcessIds: () => [10, 11],
      terminateOwnedTree: () => {
        table.rows = [row(12, 11, 1_002)]
        return 'terminated'
      },
      kill: () => ptyPhysicalExits.get(id)?.markExited()
    }
    try {
      Object.defineProperty(process, 'platform', { value: 'win32' })
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only job and close methods are used.
      ptyProcesses.set(id, proc as unknown as IPty)
      createPtyPhysicalExit(id)
      ptyLastRecognizedForeground.set(id, { name: 'codex', pid: 11, at: 1_003 })
      await shutdownLocalPty(id, { immediate })
      expect(table.rows.some(({ pid }) => pid === 11)).toBe(!immediate)
      expect(table.terminateCalls).toEqual(immediate ? [[12, 1_002]] : [])
    } finally {
      Object.defineProperty(process, 'platform', { value: platform })
      clearPtyState(id)
    }
  }
)

it('leaves shared servers, their children and the updater alive alongside a terminal command', async () => {
  const child = (pid: number, ppid: number, command: string) => ({
    ...row(pid, ppid, 1_000 + pid),
    command
  })
  table.rows = [
    row(10, 1, 1_000),
    child(11, 10, 'codex.exe agents'),
    child(
      12,
      11,
      '"C:\\Program Files\\Codex\\codex.exe" app-server --listen unix:// --managed-daemon'
    ),
    child(13, 12, 'node.exe shared.js'),
    child(14, 11, 'codex.exe app-server daemon pid-update-loop'),
    child(15, 14, 'node.exe update.js'),
    child(16, 11, 'Orca.exe --orca-background-open'),
    child(17, 16, 'node.exe daemon.js'),
    child(18, 11, 'node.exe server.js'),
    child(19, 16, 'setup.exe --updated'),
    child(20, 11, 'setup.exe /VERYSILENT'),
    child(21, 99, 'setup.exe /VERYSILENT'),
    child(22, 99, 'editor.exe .')
  ]
  const proc = {
    pid: ROOT.pid,
    listOwnedProcessIds: () => [10, 11],
    terminateOwnedTree: () => 'terminated'
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the PTY's Windows job methods are used.
  expect(await terminatePtyJob(proc as unknown as IPty, true)).toBe('terminated')
  expect(table.terminateCalls).toEqual([
    [18, 1_018],
    [20, 1_020]
  ])
})

describe('windowsProcessDescendants', () => {
  const rows = [
    row(ROOT.pid, 1, ROOT.born),
    row(11, ROOT.pid, 1_001),
    row(12, 11, 1_002),
    // Older than its listed parent: an earlier holder of pid 11 started it.
    row(13, 11, 900),
    row(14, ROOT.pid)
  ]

  it('follows parents by creation time, leaving out a child of unknown age unless strict', () => {
    expect(windowsProcessDescendants(rows, ROOT, false)).toEqual([
      { pid: 11, born: 1_001 },
      { pid: 12, born: 1_002 }
    ])
    expect(windowsProcessDescendants(rows, ROOT, true)).toBeNull()
    expect(windowsProcessDescendants(rows.slice(0, 4), ROOT, true)).toHaveLength(2)
  })

  it('is null once the root pid names another process', () => {
    expect(windowsProcessDescendants([row(ROOT.pid, 1, 5_000)], ROOT, false)).toBeNull()
    expect(windowsProcessDescendants([row(11, ROOT.pid, 1_001)], ROOT, true)).toEqual([
      { pid: 11, born: 1_001 }
    ])
  })

  it('bounds direct root children strictly before rootHandleReleasedAtMs and requires job ownership for members', async () => {
    const releaseMs = 2_000
    const legit = [row(11, ROOT.pid, 1_999), row(12, 11, 2_500)]
    const expected = [
      { pid: 11, born: 1_999 },
      { pid: 12, born: 2_500 }
    ]
    expect(windowsProcessDescendants(legit, ROOT, true, releaseMs)).toEqual(expected)
    table.rows = legit
    expect(await snapshotWindowsProcessTreeByIdentity(ROOT, releaseMs)).toEqual({
      snapshot: { root: ROOT, members: [], observed: expected }
    })
    expect(
      await snapshotWindowsProcessTreeByIdentity(ROOT, releaseMs, (pid) => pid === 11)
    ).toEqual({ snapshot: { root: ROOT, members: expected } })
    for (const s of [row(20, ROOT.pid, releaseMs), row(21, ROOT.pid, 2_001), row(22, ROOT.pid)]) {
      table.rows = [...legit, s]
      expect(await snapshotWindowsProcessTreeByIdentity(ROOT, releaseMs)).toEqual({
        snapshot: null,
        reason: 'root-pid-reused'
      })
    }
  })
})

describe('snapshotWindowsProcessTree', () => {
  it('records the tree by creation time, and proves nothing past a child of unknown age', async () => {
    table.rows = [row(ROOT.pid, 1, ROOT.born), row(11, ROOT.pid, 1_001)]
    expect(await snapshotWindowsProcessTree(ROOT.pid)).toEqual({
      root: ROOT,
      members: [{ pid: 11, born: 1_001 }]
    })
    table.rows.push(row(14, ROOT.pid))
    expect(await snapshotWindowsProcessTree(ROOT.pid)).toBeNull()
  })
})

describe('verdictForWindowsProcessTreeRows', () => {
  const snapshot = { root: ROOT, members: [{ pid: 11, born: 1_001 }] }

  it.each([
    ['nothing of the tree is listed', [row(1, 0, 1)], 'exited'],
    ['a member still runs', [row(11, 77, 1_001)], 'live'],
    ['a member pid names a later process', [row(11, 4, 5_000), row(20, 11, 5_001)], 'exited'],
    ['a member started a child after the snapshot', [row(20, 11, 2_000)], 'live'],
    ['the exited root left a child', [row(21, ROOT.pid, 2_000)], 'live'],
    ['a member pid has an unknown age', [row(11, 4)], 'unverifiable']
  ] as const)('%s', (_case, rows, verdict) => {
    expect(verdictForWindowsProcessTreeRows(snapshot, rows)).toBe(verdict)
  })

  it('keeps earlier births when an expanded member reuses a dead member pid', () => {
    const expanded = {
      root: ROOT,
      members: [
        { pid: 11, born: 1_001 },
        { pid: 11, born: 1_020 }
      ]
    }
    expect(verdictForWindowsProcessTreeRows(expanded, [row(20, 11, 1_010)])).toBe('live')
  })

  it('marks equal-timestamp root children unverifiable while excluding strictly later ones', () => {
    const releaseMs = 2_000
    const verdict = (rows: WindowsProcessIdentityRow[]) =>
      verdictForWindowsProcessTreeRows(snapshot, rows, false, releaseMs)
    expect(verdict([row(21, ROOT.pid, 1_999)])).toBe('live')
    expect(verdict([row(21, ROOT.pid, releaseMs)])).toBe('unverifiable')
    expect(verdict([row(21, ROOT.pid, releaseMs), row(11, 77, 1_001)])).toBe('live')
    expect(verdict([row(21, ROOT.pid, 2_001)])).toBe('exited')
    expect(
      verdict([row(ROOT.pid, 1, ROOT.born), row(21, ROOT.pid, releaseMs), row(22, ROOT.pid, 2_001)])
    ).toBe('live')

    const rows = [row(21, ROOT.pid, releaseMs), row(22, ROOT.pid, releaseMs), row(23, 21, 2_005)]
    const expanded = expandWindowsProcessTreeMembers(snapshot, rows, (pid) => pid === 21, releaseMs)
    expect([expanded.incomplete, expanded.snapshot.observed]).toEqual([false, undefined])
    expect(expanded.snapshot.members).toEqual(
      expect.arrayContaining([
        { pid: 21, born: releaseMs },
        { pid: 23, born: 2_005 }
      ])
    )
  })
})
