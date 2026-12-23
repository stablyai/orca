import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'
import { agentHookServer } from '../../../../agent-hooks/server/agent-hook-server'
import type { OrchestrationDb } from '../../db/orchestration-db'
import {
  createBoundRun,
  createDatabase,
  createRuntime,
  insertDirectRunMessage,
  isMailboxPointer,
  pointerCount,
  PTY_ID,
  temporaryDirectories,
  TERMINAL_HANDLE
} from './orchestration-mailbox-notification-test-harness'

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => tmpdir()), isPackaged: false },
  BrowserWindow: { fromId: vi.fn(() => null) },
  ipcMain: { on: vi.fn(), removeListener: vi.fn() },
  webContents: { fromId: vi.fn(() => null) }
}))

const databases: OrchestrationDb[] = []
const { platform } = process

afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.restoreAllMocks()
  Object.defineProperty(process, 'platform', { value: platform })
  for (const db of databases.splice(0)) {
    db.close()
  }
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

// Command Code 1.91.1 repeats this title every 5 s, busy or idle, and hides the native cursor.
const TITLE = '\x1b]0;\u2318 project\x07'
const RULE = '\u2500'.repeat(80)
const FOOTER = '? for shortcuts \u00b7 / for commands'
const screen = (above: string, input: string, footer = FOOTER): string =>
  `\x1b[?25l\x1b[H\x1b[2J${above}\r\n\r\n${RULE}\r\n\u276f ${input}\r\n${RULE}\r\n${footer}`
const REPLY = '\u23fa Asked the coordinator.'
const PLACEHOLDER = 'Ask your question...'
const READY = screen(REPLY, PLACEHOLDER)

async function idleWorker(options: {
  paint?: string
  launchAgent?: 'command-code' | null
  foreground?: () => Promise<string | null>
  /** What a wait's own foreground read names. */
  waitForeground?: string
  isWsl?: boolean
  /** A restart attached this running worker, which redraws before its next title; no hook report was saved. */
  reattached?: boolean
}) {
  vi.useFakeTimers()
  const db = createDatabase('orca-command-code-mail-')
  databases.push(db)
  const foreground = vi.fn(options.foreground ?? (async () => 'command-code'))
  const { runtime, write } = await createRuntime(db, {
    launchAgent: options.launchAgent === undefined ? 'command-code' : options.launchAgent,
    foregroundProcess: options.waitForeground ?? 'command-code',
    confirmForegroundProcess: foreground,
    isWsl: options.isWsl,
    size: { cols: 80, rows: 24 }
  })
  const print = async (data: string): Promise<void> => {
    runtime.onPtyData(PTY_ID, data, Date.now())
    await runtime.serializeMainTerminalBuffer(PTY_ID)
  }
  await runtime.listTerminals()
  if (options.reattached) {
    vi.spyOn(agentHookServer, 'readRestoredAgentStatus').mockResolvedValue(null)
    runtime.startReattachedOutputClock(PTY_ID)
    runtime.restoreReattachedAgentStatus(PTY_ID)
    await vi.advanceTimersByTimeAsync(0)
  } else {
    await print(TITLE)
  }
  await print(options.paint ?? READY)
  await vi.advanceTimersByTimeAsync(4_000)
  const run = createBoundRun(db, 'Command Code worker')
  return {
    write,
    print,
    foreground,
    send: (subject: string) => {
      const { id } = insertDirectRunMessage(db, run.id, subject)
      runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
      return id
    },
    waitForIdle: () =>
      runtime.waitForTerminal(TERMINAL_HANDLE, { condition: 'tui-idle', timeoutMs: 30_000 }).then(
        ({ satisfied }) => satisfied,
        (error: Error) => error.message
      ),
    deliveredAt: (id: string) => db.getMessageById(id)?.delivered_at,
    hold: (immediate = false) =>
      runtime.readTerminalMailHold(`run:${run.id}`, { immediate })?.kind ?? null,
    enters: () => write.mock.calls.filter(([, payload]) => payload === '\r').length
  }
}

it.each([
  ['its footer under the box', READY, 'command-code'],
  [
    'a permission-mode row above the footer',
    screen(REPLY, PLACEHOLDER, `  \u00bb permission bypass on [shift+tab]\r\n  ${FOOTER}`),
    'command-code'
  ],
  ['no launch record', READY, null]
] as const)(
  'delivers one notice to a Command Code resting with %s',
  async (_, paint, launchAgent) => {
    const worker = await idleWorker({ paint, launchAgent })
    const message = worker.send('Reply to your ask')
    await worker.print(TITLE)
    expect(worker.hold()).toBeNull()
    await vi.advanceTimersByTimeAsync(10_000)

    expect(worker.deliveredAt(message)).toEqual(expect.any(String))
    expect(pointerCount(worker.write)).toBe(1)
    expect(worker.enters()).toBe(1)
  }
)

it.each([
  ['running', false],
  ['reattached', true]
])(
  'submits a notice typed to a %s pane that repeats its title before Enter',
  async (_, reattached) => {
    const worker = await idleWorker({ reattached })
    worker.write.mockImplementation((_ptyId: string, data: string) => {
      if (isMailboxPointer(data)) {
        void worker.print(TITLE + screen(REPLY, data))
      }
      return true
    })
    const message = worker.send('Reply to your ask')
    await vi.advanceTimersByTimeAsync(10_000)

    expect(worker.deliveredAt(message)).toEqual(expect.any(String))
    expect(pointerCount(worker.write)).toBe(1)
    expect(worker.enters()).toBe(1)
  }
)

// The revert in #45155: a shell without command marks keeps the exited agent's composer on screen.
it.each([
  ['a shell', 'zsh', false],
  ['a shell after a reattach', 'zsh', true],
  ['a program it cannot name', 'node', false],
  ['nothing readable', null, false]
] as const)('types nothing while the foreground is %s', async (_, name, reattached) => {
  let inFront: string | null = name
  const worker = await idleWorker({ foreground: async () => inFront, reattached })
  const message = worker.send('Reply to your ask')
  await vi.advanceTimersByTimeAsync(60_000)

  expect(worker.write).not.toHaveBeenCalled()
  expect(worker.deliveredAt(message)).toBeNull()
  expect(worker.hold()).toBe('unverified')
  expect(worker.foreground).toHaveBeenCalledTimes(3)

  // A new message reads again, but its receipt promises nothing until a read names the agent.
  worker.send('Are you there?')
  expect(worker.hold()).toBe('unverified')
  expect(worker.hold(true)).toBe('unverified')
  inFront = 'command-code'
  await vi.advanceTimersByTimeAsync(10_000)
  expect(worker.deliveredAt(message)).toEqual(expect.any(String))
  expect(worker.enters()).toBe(1)
})

it.each([
  ['zsh', '$ ', false, 'timeout'],
  ['zsh', '$ ', true, 'timeout'],
  ['pwsh.exe', 'PS C:\\repo> ', false, 'timeout'],
  ['command-code', '', false, true]
] as const)(
  'settles a tui-idle wait on its composer by the foreground: %s, prompt %j, reattached %s',
  async (waitForeground, prompt, reattached, outcome) => {
    const worker = await idleWorker({
      paint: prompt ? `${READY}\r\n${prompt}` : READY,
      waitForeground,
      foreground: async () => waitForeground,
      reattached
    })
    const wait = worker.waitForIdle()
    await vi.dynamicImportSettled()
    await vi.advanceTimersByTimeAsync(30_000)

    expect(await wait).toBe(outcome)
  }
)

it('refuses mail at once where no foreground read can name the agent', async () => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  const worker = await idleWorker({ foreground: async () => 'wsl.exe', isWsl: true })
  worker.send('Reply to your ask')

  expect(worker.hold()).toBe('unverified')
  expect(worker.hold(true)).toBe('unverified')
  await vi.advanceTimersByTimeAsync(60_000)
  expect(worker.write).not.toHaveBeenCalled()
  expect(worker.foreground).not.toHaveBeenCalled()
})

it('delivers when each foreground read outlasts the quiet between title repeats', async () => {
  let finishRead = (_name: string): void => {}
  const worker = await idleWorker({
    foreground: () => new Promise((resolve) => (finishRead = resolve))
  })
  const message = worker.send('Reply to your ask')
  for (let repeat = 0; repeat < 6; repeat += 1) {
    await vi.advanceTimersByTimeAsync(2_000)
    await worker.print(TITLE)
    await vi.advanceTimersByTimeAsync(2_000)
    finishRead('command-code')
    await vi.advanceTimersByTimeAsync(1_000)
  }

  expect(worker.deliveredAt(message)).toEqual(expect.any(String))
  expect(pointerCount(worker.write)).toBe(1)
  expect(worker.enters()).toBe(1)
  expect(worker.foreground).toHaveBeenCalledTimes(2)
})

it('presses no Enter when Command Code leaves after its notice is typed', async () => {
  let inFront = 'command-code'
  const worker = await idleWorker({ foreground: async () => inFront })
  worker.write.mockImplementation((_ptyId: string, data: string) => {
    if (isMailboxPointer(data)) {
      inFront = 'zsh'
      void worker.print(`${screen(REPLY, data)}\r\n$ `)
    }
    return true
  })
  const message = worker.send('Reply to your ask')
  await vi.advanceTimersByTimeAsync(60_000)

  expect(pointerCount(worker.write)).toBe(1)
  expect(worker.enters()).toBe(0)
  expect(worker.deliveredAt(message)).toBeNull()
  expect(worker.hold()).toBe('unverified')
})

it('delivers after one foreground read fails', async () => {
  let reads = 0
  const worker = await idleWorker({
    foreground: async () => (++reads === 1 ? null : 'command-code')
  })
  const message = worker.send('Reply to your ask')
  await vi.advanceTimersByTimeAsync(10_000)

  expect(worker.deliveredAt(message)).toEqual(expect.any(String))
  expect(pointerCount(worker.write)).toBe(1)
  expect(worker.enters()).toBe(1)
})

it('holds mail over a draft until the composer is empty', async () => {
  const worker = await idleWorker({ paint: screen(REPLY, 'half a thought') })
  const message = worker.send('Reply to your ask')
  await vi.advanceTimersByTimeAsync(10_000)
  expect(worker.write).not.toHaveBeenCalled()

  await worker.print(READY)
  await vi.advanceTimersByTimeAsync(10_000)
  expect(worker.deliveredAt(message)).toEqual(expect.any(String))
  expect(worker.enters()).toBe(1)
})

it('holds later mail through the turn its first notice started, then over a draft', async () => {
  const worker = await idleWorker({})
  const first = worker.send('Reply to your ask')
  await vi.advanceTimersByTimeAsync(3_000)
  expect(worker.deliveredAt(first)).toEqual(expect.any(String))

  await worker.print(screen('\u2736 Working', PLACEHOLDER))
  const second = worker.send('And another thing')
  for (let tick = 0; tick < 10; tick += 1) {
    await vi.advanceTimersByTimeAsync(1_000)
    await worker.print(screen(`\u2736 Working (${tick}s)`, PLACEHOLDER))
  }
  await worker.print(screen(REPLY, 'half a thought'))
  await vi.advanceTimersByTimeAsync(10_000)
  expect(pointerCount(worker.write)).toBe(1)

  await worker.print(READY)
  await vi.advanceTimersByTimeAsync(10_000)
  expect(worker.deliveredAt(second)).toEqual(expect.any(String))
  expect(pointerCount(worker.write)).toBe(2)
  expect(worker.enters()).toBe(2)
})
