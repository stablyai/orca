import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createWindowsHookRootEvidenceReader } from './windows-hook-root-evidence'

// Guards #80076: a sender that could not be proved forked the console helper from the main process
// on every turn, for as long as it ran.
type Row = { pid: number; ppid: number; name: string; creationTimeMs: number }

const host = vi.hoisted(() => {
  const rows: Row[] = []
  return { rows, attached: new Set<number>(), forks: 0 }
})

vi.mock('../../windows/windows-process-table', () => ({
  readWindowsProcessIdentityTable: async () => [...host.rows],
  readWindowsProcessIdentityTableFresh: async () => [...host.rows]
}))
vi.mock('../../providers/foreground/windows/console-attached-processes', () => ({
  readWindowsConsoleAttachedProcessIds: async () => {
    host.forks += 1
    return host.attached.size > 0 ? new Set(host.attached) : null
  }
}))

const NOW = 1_800_000_000_000
const ROOT = 500
const TURNS = 10
const UNAVAILABLE = { verdict: 'unattached', unavailable: true }
const UNPROVED = { verdict: 'unattached' }

function start(pid: number, ppid: number, name: string, creationTimeMs = pid): void {
  host.rows.push({ pid, ppid, name, creationTimeMs })
}

function exit(pid: number): void {
  host.rows = host.rows.filter((row) => row.pid !== pid)
  host.attached.delete(pid)
}

function pane() {
  const root = { pid: ROOT, incarnation: 'pty-a' }
  const read = createWindowsHookRootEvidenceReader(async () => ({ ...root }))
  const turn = (pid: number) =>
    read({
      paneKey: 'pane-a',
      worktreeId: undefined,
      agent: 'claude',
      process: { pid, platform: 'win32', startTime: String(pid) }
    })
  /** The helper forks a run of identical turns costs, which must all give `expected`. */
  const forksFor = async (pid: number, expected: unknown): Promise<number> => {
    const before = host.forks
    for (let index = 0; index < TURNS; index++) {
      expect(await turn(pid)).toEqual(expected)
    }
    return host.forks - before
  }
  return { root, turn, forksFor }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  host.rows = []
  host.forks = 0
  start(100, 1, 'Orca.exe')
  start(ROOT, 100, 'bash.exe')
  start(510, ROOT, 'bash.exe')
  host.attached = new Set([ROOT, 510])
})

afterEach(() => {
  vi.useRealTimers()
})

it('reads the console once for a sender whose parent is gone, until another agent may join it', async () => {
  const { root, forksFor } = pane()
  start(600, 599, 'claude.exe')
  host.attached.add(600)
  expect(await forksFor(600, UNAVAILABLE)).toBe(1)

  // Its own subagents and agents in other panes cannot change the answer.
  start(610, 600, 'claude.exe', NOW + 60_000)
  host.attached.add(610)
  start(700, 100, 'pwsh.exe', NOW + 60_000)
  start(710, 700, 'codex.exe', NOW + 60_001)
  expect(await forksFor(600, UNAVAILABLE)).toBe(0)

  start(620, 510, 'codex.exe', NOW + 60_000)
  host.attached.add(620)
  expect(await forksFor(600, UNPROVED)).toBe(1)
  exit(620)
  expect(await forksFor(600, UNAVAILABLE)).toBe(0)

  root.incarnation = 'pty-b'
  expect(await forksFor(600, UNAVAILABLE)).toBe(1)
})

it('reads the console once for a sender that is not on it', async () => {
  const { forksFor } = pane()
  start(600, 599, 'claude.exe')
  start(630, 510, 'claude.exe', 630)
  expect(await forksFor(600, UNPROVED)).toBe(1)
  expect(await forksFor(630, UNPROVED)).toBe(0)
})

it('reads the console again to prove a sender once the other agent on it exits', async () => {
  const { turn, forksFor } = pane()
  start(600, 510, 'claude.exe')
  start(620, 510, 'codex.exe')
  host.attached.add(600).add(620)
  expect(await forksFor(600, UNPROVED)).toBe(1)
  exit(620)
  expect(await turn(600)).toEqual({ verdict: 'root', binding: 'pty-a' })
  expect(host.forks).toBe(2)
})

it('never remembers a failed read', async () => {
  const { turn, forksFor } = pane()
  start(600, 510, 'claude.exe')
  host.attached = new Set()
  expect(await forksFor(600, UNAVAILABLE)).toBe(TURNS)
  host.attached = new Set([ROOT, 510, 600])
  expect(await turn(600)).toEqual({ verdict: 'root', binding: 'pty-a' })
})
