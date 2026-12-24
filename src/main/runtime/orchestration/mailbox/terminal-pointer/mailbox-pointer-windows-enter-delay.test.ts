import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createBoundRun,
  createRuntime,
  driveToLiveIdle,
  insertDirectRunMessage,
  LEAF_ID,
  pointerCount,
  PTY_ID,
  TAB_ID,
  temporaryDirectories,
  TERMINAL_HANDLE,
  WORKTREE_ID
} from './orchestration-mailbox-notification-test-harness'
import { OrchestrationDb } from '../../db/orchestration-db'
import '../../db/contract-constants'
import '../../db/messages/mailbox-routing-page'
import '../../db/dispatch-row-writer'
import '../../db/attempt-outcome-projection'

const host = vi.hoisted((): { platform: NodeJS.Platform } => ({ platform: 'darwin' }))

vi.mock('../../../terminal/input/pty-write-host-platform', () => ({
  resolvePtyWriteHostPlatform: () => host.platform
}))
vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => tmpdir()), isPackaged: false },
  BrowserWindow: { fromId: vi.fn(() => null) },
  ipcMain: { on: vi.fn(), removeListener: vi.fn() },
  webContents: { fromId: vi.fn(() => null) }
}))

type Runtime = Awaited<ReturnType<typeof createRuntime>>['runtime']
type PaneEdge = 'park' | 'working' | 'idle' | 'exit'

function applyPaneEdge(runtime: Runtime, edge: PaneEdge): void {
  if (edge === 'park') {
    void runtime.syncWindowGraph(1, {
      tabs: [
        {
          tabId: TAB_ID,
          worktreeId: WORKTREE_ID,
          title: 'Codex',
          activeLeafId: LEAF_ID,
          layout: null
        }
      ],
      leaves: [
        {
          tabId: TAB_ID,
          worktreeId: WORKTREE_ID,
          leafId: LEAF_ID,
          paneRuntimeId: 1,
          ptyId: PTY_ID,
          parked: true
        }
      ]
    })
  } else if (edge === 'exit') {
    runtime.onPtyExit(PTY_ID, 0, 'mailbox-incarnation', { providerExitObserved: true })
  } else {
    runtime.onPtyData(
      PTY_ID,
      edge === 'working' ? '\x1b]0;⠋ Codex\x07' : '\x1b]0;Codex done\x07',
      Date.now()
    )
  }
}

/** Ms from an idle Codex notice's write to its Enter (null: none) on a `platform` host, and the
 *  notice's length, when the pane sees `edges` (keyed by ms after the write; -1 is before the write settles). */
async function noticeEnterDelay(
  platform: NodeJS.Platform,
  edges: Record<number, PaneEdge[]> = {}
): Promise<{ waitedMs: number | null; noticeChars: number }> {
  host.platform = platform
  vi.useFakeTimers()
  const db = new OrchestrationDb(':memory:')
  const { runtime, write } = await createRuntime(db)
  await driveToLiveIdle(runtime)
  insertDirectRunMessage(db, createBoundRun(db, 'Enter delay Run').id, 'Reply')
  runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
  expect(pointerCount(write)).toBe(1)
  for (const edge of edges[-1] ?? []) {
    applyPaneEdge(runtime, edge)
  }
  await vi.advanceTimersByTimeAsync(0)
  let waitedMs = 0
  while (!write.mock.calls.some(([, payload]) => payload === '\r') && waitedMs < 10_000) {
    for (const edge of edges[waitedMs] ?? []) {
      applyPaneEdge(runtime, edge)
    }
    await vi.advanceTimersByTimeAsync(10)
    waitedMs += 10
  }
  db.close()
  return {
    waitedMs: waitedMs < 10_000 ? waitedMs : null,
    noticeChars: String(write.mock.calls[0]?.[1]).length
  }
}

// Windows Codex reads a typed notice a key at a time and keeps an Enter sent mid-read as a newline.
describe('mailbox notice Enter delay', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    for (const directory of temporaryDirectories.splice(0)) {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('holds a cold-parked Enter resumed early until the delay after the write', async () => {
    const enterAfter = async (edges: Record<number, PaneEdge[]>): Promise<number | null> =>
      (await noticeEnterDelay('win32', edges)).waitedMs
    const delayMs = await enterAfter({})
    // Rest seen before the write settles, then inside the delay.
    expect(await enterAfter({ [-1]: ['park', 'working', 'idle'] })).toBe(delayMs)
    expect(await enterAfter({ 50: ['park', 'idle'] })).toBe(delayMs)
    // Deferred, resumed, deferred again and resumed, all inside the delay.
    expect(
      await enterAfter({ 20: ['park', 'working'], 60: ['idle'], 100: ['working'], 140: ['idle'] })
    ).toBe(delayMs)
    // Resumed after the delay: Enter goes at once.
    expect(await enterAfter({ 20: ['park', 'working'], 2000: ['idle'] })).toBe(2010)
    // The terminal exits while the resumed Enter waits.
    expect(await enterAfter({ 50: ['park', 'idle'], 100: ['exit'] })).toBeNull()
  })

  it('keeps 500 ms off Windows and waits out the key-by-key read on a Windows host', async () => {
    expect((await noticeEnterDelay('darwin')).waitedMs).toBe(500)
    expect((await noticeEnterDelay('linux')).waitedMs).toBe(500)
    const windows = await noticeEnterDelay('win32')
    // At least the 500 ms settle plus 3 ms per key event Codex reads.
    expect(windows.waitedMs).toBeGreaterThanOrEqual(500 + 3 * windows.noticeChars)
    expect(windows.waitedMs).toBeLessThan(10_000)
  })
})
