import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { readPaneConsoleProcessIds } from './console-attached-processes'
import type { WindowsPaneProcessInventory, WindowsProcessCandidate } from './process-rows'

// Guards #63065 (fixed by PR #63067): each read forks conpty_console_list_agent, re-run by every keystroke's
// foreground confirmation.
const ROOT_CREATED_MS = 500

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['performance'] })
})

afterEach(() => {
  vi.useRealTimers()
})

const isAgentCandidate = (candidate: WindowsProcessCandidate): boolean =>
  candidate.name === 'claude.exe'

function pane(rootPid: number): {
  claude: WindowsProcessCandidate
  mcpServer: WindowsProcessCandidate
  attached: Set<number>
  forks: () => number
  confirm: (
    candidates: WindowsProcessCandidate[],
    rootCreationTimeMs?: number
  ) => Promise<ReadonlySet<number> | null>
} {
  const attached = new Set([rootPid])
  let forks = 0
  const read = async (): Promise<ReadonlySet<number>> => {
    forks += 1
    return new Set(attached)
  }
  const inventory = (
    candidates: WindowsProcessCandidate[],
    rootCreationTimeMs: number
  ): WindowsPaneProcessInventory => ({ candidates, anchorRow: null, rootCreationTimeMs })
  const claude = { pid: rootPid + 1, ppid: rootPid, name: 'claude.exe', command: 'claude.exe' }
  const mcpServer = { pid: rootPid + 2, ppid: claude.pid, name: 'node.exe', command: 'node.exe' }
  return {
    claude: { ...claude, depth: 1, creationTimeMs: 1_000 },
    mcpServer: { ...mcpServer, depth: 2, creationTimeMs: 2_000 },
    attached,
    forks: () => forks,
    confirm: (candidates, rootCreationTimeMs = ROOT_CREATED_MS) =>
      readPaneConsoleProcessIds(
        rootPid,
        inventory(candidates, rootCreationTimeMs),
        isAgentCandidate,
        read
      )
  }
}

it('forks the console helper once while the pane keeps the same processes', async () => {
  const { claude, mcpServer, attached, forks, confirm } = pane(50_784)
  // A helper on its own console stays classified as detached; only agents need a second look.
  attached.add(claude.pid)
  for (let keystroke = 0; keystroke < 5; keystroke++) {
    await expect(confirm([mcpServer, claude])).resolves.toContain(claude.pid)
    vi.advanceTimersByTime(2_000)
  }
  expect(forks()).toBe(1)

  // The reuse is bounded in time for a process that leaves the console after the read.
  vi.advanceTimersByTime(60_000)
  await confirm([mcpServer, claude])
  expect(forks()).toBe(2)
})

it('reads the console again for any process the previous read did not classify', async () => {
  const { claude, mcpServer, attached, forks, confirm } = pane(61_220)
  // claude.exe is in the process table before it connects to the pane console.
  await expect(confirm([claude])).resolves.not.toContain(claude.pid)
  attached.add(claude.pid)
  await expect(confirm([claude])).resolves.toContain(claude.pid)
  await confirm([claude])
  expect(forks()).toBe(2)

  await confirm([mcpServer, claude])
  expect(forks()).toBe(3)
  // Same pid, new process: the earlier classification belonged to another process.
  await confirm([mcpServer, { ...claude, creationTimeMs: 3_000 }])
  expect(forks()).toBe(4)
  // A new pane shell that reused the root pid while the old agent still names it as parent.
  await confirm([mcpServer, { ...claude, creationTimeMs: 3_000 }], ROOT_CREATED_MS + 10_000)
  expect(forks()).toBe(5)
})
