import { runProcess, spawnProcess } from '@orca/process-host'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { errorMessage } from '#shared/errors/error-message'
import { psLocaleEnvironment } from '#shared/process-observation/tables/ps-locale-environment'

/** Where simulator copies go on a host that has a clipboard. */
export type SimulatorHostClipboard = {
  /** The person's setting, read when a pane starts showing a simulator and again for each copy. */
  enabled: () => boolean
  /** Both run in the clipboard queue: `shouldWrite` right before the write (false drops it), `afterWrite` right after. */
  write: (
    text: string,
    shouldWrite: () => Promise<boolean>,
    afterWrite: (changeCount?: number | null) => Promise<unknown>,
    watch: { expectedChangeCount: number; signal: AbortSignal }
  ) => Promise<unknown>
}

// The guest pasteboard daemon posts this Darwin notification for each change, from apps and simctl alike.
const PASTEBOARD_CHANGED = 'com.apple.pasteboard.notify.changed'
// Also runs inside the shared clipboard queue, so a slow read must not hold other writes for long.
const HOST_READ_TIMEOUT_MS = 2_000
const RESPAWN_MIN_MS = 1_000
const RESPAWN_MAX_MS = 30_000

let hostClipboard: SimulatorHostClipboard | null = null

export function setSimulatorHostClipboard(next: SimulatorHostClipboard | null): void {
  hostClipboard = next
}

type Watch = { viewers: number; stop: () => void }
const watches = new Map<string, Watch>()
// Bumped when sync is turned off, so a stream opened before that cannot start syncing again.
let syncGeneration = 0

/** False until the person opts in; code that exists only for sync must not run then. */
export function isSimulatorClipboardSyncOn(): boolean {
  return hostClipboard?.enabled() === true
}

/** Take when a pane's stream starts; null when sync is off then, so the stream never syncs. */
export function simulatorClipboardSyncTicket(): number | null {
  return isSimulatorClipboardSyncOn() ? syncGeneration : null
}

/** Copies text from `udid`'s pasteboard to the host while any caller holds the returned release. */
export function watchSimulatorClipboard(udid: string, ticket: number | null): () => void {
  const clipboard = hostClipboard
  if (ticket !== syncGeneration || !clipboard?.enabled()) {
    return () => {}
  }
  let watch = watches.get(udid)
  if (!watch) {
    watch = { viewers: 0, stop: startWatch(udid, clipboard) }
    watches.set(udid, watch)
  }
  const held = watch
  held.viewers += 1
  let released = false
  return () => {
    if (released) {
      return
    }
    released = true
    held.viewers -= 1
    if (held.viewers === 0 && watches.get(udid) === held) {
      watches.delete(udid)
      held.stop()
    }
  }
}

/** Turning sync off stops every watch: a simulator already showing syncs again only once reopened. */
export function stopSimulatorClipboardWatches(): void {
  syncGeneration += 1
  for (const watch of watches.values()) {
    watch.stop()
  }
  watches.clear()
}

// changeCount, read on both sides of the text, tells a newer host copy apart even with equal text.
const HOST_CLIPBOARD_SCRIPT = String.raw`ObjC.import('AppKit')
const pasteboard = $.NSPasteboard.generalPasteboard
const changeCount = Number(pasteboard.changeCount)
const text = pasteboard.stringForType($.NSPasteboardTypeString)
const unchanged = Number(pasteboard.changeCount) === changeCount
JSON.stringify(unchanged ? { changeCount, text: text.isNil() ? null : ObjC.unwrap(text) } : null)
  .replace(/[\u007f-\uffff]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'))`

const HOST_CHANGE_COUNT_SCRIPT = `ObjC.import('AppKit'); String($.NSPasteboard.generalPasteboard.changeCount)`

type HostClipboardState = { changeCount: number; text: string | null }
// The host changeCount right after this watch's last write, so that write is not taken for a host copy.
// Per watch: another simulator's write counts as a newer host copy, so an older copy cannot replace it.
type OwnWrite = { changeCount: number | null }

function parseHostClipboard(stdout: string): HostClipboardState | null {
  try {
    const parsed: unknown = JSON.parse(stdout)
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      !('changeCount' in parsed) ||
      !('text' in parsed)
    ) {
      return null
    }
    const { changeCount, text } = parsed
    return typeof changeCount === 'number' && (typeof text === 'string' || text === null)
      ? { changeCount, text }
      : null
  } catch {
    return null
  }
}

// A subprocess: an Electron read on main can block on a promised pasteboard item (#58572).
async function runHostScript(script: string): Promise<string | null> {
  const result = await runProcess({
    program: '/usr/bin/osascript',
    args: ['-l', 'JavaScript', '-e', script],
    timeoutMs: HOST_READ_TIMEOUT_MS,
    env: psLocaleEnvironment()
  }).catch(() => null)
  return result?.code === 0 && !result.timedOut && !result.stdoutTruncated ? result.stdout : null
}

async function readHostClipboard(): Promise<HostClipboardState | null> {
  const stdout = await runHostScript(HOST_CLIPBOARD_SCRIPT)
  return stdout === null ? null : parseHostClipboard(stdout)
}

// Count only: this runs in the shared clipboard queue, so it must not copy the host text.
export async function readHostChangeCount(): Promise<number | null> {
  if (process.platform !== 'darwin') {
    return null
  }
  const stdout = (await runHostScript(HOST_CHANGE_COUNT_SCRIPT))?.trim()
  return stdout && /^\d+$/.test(stdout) ? Number(stdout) : null
}

async function copyToHost(
  udid: string,
  clipboard: SimulatorHostClipboard,
  signal: AbortSignal,
  countAtChange: Promise<number | null>,
  ownWrite: OwnWrite
): Promise<void> {
  const allowed = (): boolean => !signal.aborted && clipboard.enabled()
  if (!allowed()) {
    return
  }
  const before = await countAtChange
  if (before === null) {
    return
  }
  // A count past the snapshot is a newer host copy, unless it is this watch's own last write.
  const unchanged = (count: number | null | undefined): boolean =>
    count != null && (count === before || count === ownWrite.changeCount)
  // Loaded here so registering the emulator handlers at startup does not load the paste code.
  const { orcaStagedSimulatorTextCheck, readSimulatorPasteboard } =
    await import('./simulator-text-input')
  const isOrcaStaged = orcaStagedSimulatorTextCheck(udid)
  const text = await readSimulatorPasteboard(udid)
  if (!text || isOrcaStaged(text) || !allowed()) {
    return
  }
  // Host text is read only now, for a real guest copy. Simulator.app syncs host copies in; writing
  // one back as plain text would drop its rich content.
  const host = await readHostClipboard()
  if (!host || !unchanged(host.changeCount) || host.text === text || !allowed()) {
    return
  }
  // Rechecked in the queue: the pane, the setting or the host clipboard may have changed meanwhile.
  // The count after the write is read in the queue too, before any other Orca write can land.
  await clipboard.write(
    text,
    async () => allowed() && unchanged(await readHostChangeCount()) && allowed(),
    async (count) => {
      ownWrite.changeCount = count === undefined ? await readHostChangeCount() : count
    },
    { expectedChangeCount: host.changeCount, signal }
  )
}

function startWatch(udid: string, clipboard: SimulatorHostClipboard): () => void {
  const watch = new AbortController()
  const { signal } = watch
  let child: ChildProcessWithoutNullStreams | null = null
  let respawnTimer: ReturnType<typeof setTimeout> | null = null
  let respawnDelay = RESPAWN_MIN_MS
  let reading = false
  let hostAtLatestChange: Promise<number | null> | null = null
  const ownWrite: OwnWrite = { changeCount: null }
  // One snapshot read at a time. Each change gets a read that starts after it; changes made before
  // that read starts share it.
  let lastSnapshot: Promise<unknown> = Promise.resolve()
  let unstartedSnapshot: Promise<number | null> | null = null
  const snapshotAfterNow = (): Promise<number | null> => {
    if (!unstartedSnapshot) {
      const next = lastSnapshot.then(() => {
        unstartedSnapshot = null
        return readHostChangeCount()
      })
      unstartedSnapshot = next
      lastSnapshot = next
    }
    return unstartedSnapshot
  }

  const onChanged = (): void => {
    if (signal.aborted || !clipboard.enabled()) {
      return
    }
    // The latest change's snapshot, so a host copy made after it wins and one made before it does not.
    hostAtLatestChange = snapshotAfterNow()
    if (reading) {
      return
    }
    reading = true
    void (async () => {
      while (hostAtLatestChange && !signal.aborted) {
        const hostAtChange = hostAtLatestChange
        hostAtLatestChange = null
        await copyToHost(udid, clipboard, signal, hostAtChange, ownWrite).catch(() => {
          // The cause can name platform state, and the copied text must never reach a log.
          console.warn('[emulator] could not copy the simulator pasteboard to this computer')
        })
      }
      reading = false
    })()
  }

  const respawnLater = (startedAt: number): void => {
    // A watcher that ran a while had a working boot, so its next failure starts the backoff over.
    const delay = Date.now() - startedAt > RESPAWN_MAX_MS ? RESPAWN_MIN_MS : respawnDelay
    respawnDelay = Math.min(delay * 2, RESPAWN_MAX_MS)
    respawnTimer = setTimeout(spawnWatcher, delay)
  }

  // A reboot or a spawn racing the boot ends notifyutil while the pane still shows the simulator.
  const spawnWatcher = (): void => {
    const startedAt = Date.now()
    let next: ChildProcessWithoutNullStreams
    try {
      // Killing simctl also ends notifyutil inside the simulator; shutting the simulator down ends both.
      next = spawnProcess({
        program: 'xcrun',
        args: ['simctl', 'spawn', udid, 'notifyutil', '-w', PASTEBOARD_CHANGED],
        stdio: 'pipe'
      })
      next.stdout.on('data', onChanged)
    } catch (error) {
      // Runs from a frame or a timer, where a throw would be an uncaught exception in main.
      console.warn('[emulator] could not watch the simulator pasteboard:', errorMessage(error))
      respawnLater(startedAt)
      return
    }
    child = next
    next.stdout.on('error', () => {})
    next.stderr.resume()
    next.on('error', (error) => {
      console.warn('[emulator] could not watch the simulator pasteboard:', error.message)
    })
    next.on('close', () => {
      if (!signal.aborted && child === next) {
        respawnLater(startedAt)
      }
    })
  }
  spawnWatcher()

  return () => {
    watch.abort()
    if (respawnTimer !== null) {
      clearTimeout(respawnTimer)
    }
    child?.kill()
  }
}
