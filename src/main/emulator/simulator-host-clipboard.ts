import { runProcess, spawnProcess } from '@orca/process-host'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { psLocaleEnvironment } from '../../shared/process-observation/tables/ps-locale-environment'
import { readSimulatorPasteboard, orcaStagedSimulatorTextCheck } from './simulator-text-input'

/** Where simulator copies go on a host that has a clipboard. */
export type SimulatorHostClipboard = {
  /** The person's setting, read when a pane starts showing a simulator and again for each copy. */
  enabled: () => boolean
  /** `shouldWrite` runs in the clipboard queue right before the write; false drops it. */
  write: (text: string, shouldWrite: () => Promise<boolean>) => Promise<unknown>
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

/** Take when a pane's stream starts; null when sync is off then, so the stream never syncs. */
export function simulatorClipboardSyncTicket(): number | null {
  return hostClipboard?.enabled() ? syncGeneration : null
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

// changeCount tells a newer host copy apart even when its text matches; read on both sides of the
// text, so the text belongs to that count. Escaping keeps the output locale-proof.
const HOST_CLIPBOARD_SCRIPT = String.raw`ObjC.import('AppKit')
const pasteboard = $.NSPasteboard.generalPasteboard
const changeCount = Number(pasteboard.changeCount)
const text = pasteboard.stringForType($.NSPasteboardTypeString)
const unchanged = Number(pasteboard.changeCount) === changeCount
JSON.stringify(unchanged ? { changeCount, text: text.isNil() ? null : ObjC.unwrap(text) } : null)
  .replace(/[\u007f-\uffff]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'))`

type HostClipboardState = { changeCount: number; text: string | null }
/** The host changeCount right after Orca's last simulator write, so that write is not taken for a host copy. */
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
async function readHostClipboard(): Promise<HostClipboardState | null> {
  const result = await runProcess({
    program: '/usr/bin/osascript',
    args: ['-l', 'JavaScript', '-e', HOST_CLIPBOARD_SCRIPT],
    timeoutMs: HOST_READ_TIMEOUT_MS,
    env: psLocaleEnvironment()
  }).catch(() => null)
  return result?.code === 0 && !result.timedOut && !result.stdoutTruncated
    ? parseHostClipboard(result.stdout)
    : null
}

async function copyToHost(
  udid: string,
  clipboard: SimulatorHostClipboard,
  watching: () => boolean,
  hostAtChange: Promise<HostClipboardState | null>,
  ownWrite: OwnWrite
): Promise<void> {
  const allowed = (): boolean => watching() && clipboard.enabled()
  if (!allowed()) {
    return
  }
  const hostBefore = await hostAtChange
  const isOrcaStaged = orcaStagedSimulatorTextCheck(udid)
  const text = await readSimulatorPasteboard(udid)
  // Simulator.app syncs the host clipboard in; writing that back as plain text would drop the
  // files or rich text it came with. Unread, the host may hold exactly that, so nothing is written.
  if (!hostBefore || !text || isOrcaStaged(text) || hostBefore.text === text || !allowed()) {
    return
  }
  // Rechecked in the queue: the pane, the setting or the host clipboard may have changed meanwhile.
  let written = false
  await clipboard.write(text, async () => {
    if (!allowed()) {
      return false
    }
    const count = (await readHostClipboard())?.changeCount
    written = allowed() && (count === hostBefore.changeCount || count === ownWrite.changeCount)
    return written
  })
  if (written) {
    const hostAfter = await readHostClipboard()
    ownWrite.changeCount = hostAfter?.text === text ? hostAfter.changeCount : null
  }
}

function startWatch(udid: string, clipboard: SimulatorHostClipboard): () => void {
  let stopped = false
  let child: ChildProcessWithoutNullStreams | null = null
  let respawnTimer: ReturnType<typeof setTimeout> | null = null
  let respawnDelay = RESPAWN_MIN_MS
  let reading = false
  let hostAtLatestChange: Promise<HostClipboardState | null> | null = null
  const ownWrite: OwnWrite = { changeCount: null }

  const onChanged = (): void => {
    if (stopped || !clipboard.enabled()) {
      return
    }
    // Snapshot the host now, not when a read already running finishes: a host copy made after the
    // simulator's is newer and must win. A burst reuses the waiting snapshot, which only drops more.
    hostAtLatestChange ??= readHostClipboard()
    if (reading) {
      return
    }
    reading = true
    void (async () => {
      while (hostAtLatestChange && !stopped) {
        const hostAtChange = hostAtLatestChange
        hostAtLatestChange = null
        await copyToHost(udid, clipboard, () => !stopped, hostAtChange, ownWrite).catch(() => {
          // The cause can name platform state, and the copied text must never reach a log.
          console.warn('[emulator] could not copy the simulator pasteboard to this computer')
        })
      }
      reading = false
    })()
  }

  // A reboot or a spawn racing the boot ends notifyutil while the pane still shows the simulator.
  const spawnWatcher = (): void => {
    const startedAt = Date.now()
    // Killing simctl also ends notifyutil inside the simulator; shutting the simulator down ends both.
    const next = spawnProcess({
      program: 'xcrun',
      args: ['simctl', 'spawn', udid, 'notifyutil', '-w', PASTEBOARD_CHANGED],
      stdio: 'pipe'
    })
    child = next
    next.stdout.on('data', onChanged)
    next.stdout.on('error', () => {})
    next.stderr.resume()
    next.on('error', (error) => {
      console.warn('[emulator] could not watch the simulator pasteboard:', error.message)
    })
    next.on('close', () => {
      if (stopped || child !== next) {
        return
      }
      // A watcher that ran a while had a working boot, so its next failure starts the backoff over.
      const delay = Date.now() - startedAt > RESPAWN_MAX_MS ? RESPAWN_MIN_MS : respawnDelay
      respawnDelay = Math.min(delay * 2, RESPAWN_MAX_MS)
      respawnTimer = setTimeout(spawnWatcher, delay)
    })
  }
  spawnWatcher()

  return () => {
    stopped = true
    if (respawnTimer !== null) {
      clearTimeout(respawnTimer)
    }
    child?.kill()
  }
}
