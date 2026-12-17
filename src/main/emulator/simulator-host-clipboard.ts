import { runProcess, spawnProcess } from '@orca/process-host'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { psLocaleEnvironment } from '../../shared/process-observation/tables/ps-locale-environment'
import { readSimulatorPasteboard, orcaStagedSimulatorTextCheck } from './simulator-text-input'

/** Where simulator copies go on a host that has a clipboard. */
export type SimulatorHostClipboard = {
  /** The person's setting, read when a pane starts showing a simulator and again for each copy. */
  enabled: () => boolean
  /** `shouldWrite` is checked again in the clipboard queue, right before the write. */
  write: (text: string, shouldWrite: () => boolean) => Promise<unknown>
}

// The guest pasteboard daemon posts this Darwin notification for each change, from apps and simctl alike.
const PASTEBOARD_CHANGED = 'com.apple.pasteboard.notify.changed'
const HOST_READ_TIMEOUT_MS = 5_000
const RESPAWN_MIN_MS = 1_000
const RESPAWN_MAX_MS = 30_000

let hostClipboard: SimulatorHostClipboard | null = null

export function setSimulatorHostClipboard(next: SimulatorHostClipboard | null): void {
  hostClipboard = next
}

type Watch = { viewers: number; stop: () => void }
const watches = new Map<string, Watch>()

/** Copies text from `udid`'s pasteboard to the host while any caller holds the returned release. */
export function watchSimulatorClipboard(udid: string): () => void {
  const clipboard = hostClipboard
  if (!clipboard?.enabled()) {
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
    if (held.viewers === 0) {
      watches.delete(udid)
      held.stop()
    }
  }
}

// Run as a subprocess: an Electron read on main can block on a promised pasteboard item (#58572).
async function readHostClipboard(): Promise<string | null> {
  const result = await runProcess({
    program: '/usr/bin/pbpaste',
    args: [],
    timeoutMs: HOST_READ_TIMEOUT_MS,
    env: psLocaleEnvironment()
  })
  return result.code === 0 && !result.stdoutTruncated ? result.stdout : null
}

async function copyToHost(
  udid: string,
  clipboard: SimulatorHostClipboard,
  watching: () => boolean
): Promise<void> {
  const allowed = (): boolean => watching() && clipboard.enabled()
  if (!allowed()) {
    return
  }
  const isOrcaStaged = orcaStagedSimulatorTextCheck(udid)
  const text = await readSimulatorPasteboard(udid)
  if (!text || isOrcaStaged(text)) {
    return
  }
  // Simulator.app syncs the host clipboard in; writing it back as plain text would drop the files
  // or rich text it came with. Unread, the host may hold exactly that, so nothing is written.
  const hostText = await readHostClipboard()
  // The reads can take seconds: the pane may have closed or the setting turned off meanwhile.
  if (hostText === null || hostText === text || !allowed()) {
    return
  }
  // Queued behind other clipboard writes, so checked again right before the write itself.
  await clipboard.write(text, allowed)
}

function startWatch(udid: string, clipboard: SimulatorHostClipboard): () => void {
  let stopped = false
  let child: ChildProcessWithoutNullStreams | null = null
  let respawnTimer: ReturnType<typeof setTimeout> | null = null
  let respawnDelay = RESPAWN_MIN_MS
  let reading = false
  let changedWhileReading = false

  const onChanged = (): void => {
    if (reading) {
      changedWhileReading = true
      return
    }
    reading = true
    void (async () => {
      do {
        changedWhileReading = false
        await copyToHost(udid, clipboard, () => !stopped).catch(() => {
          // The cause can name platform state, and the copied text must never reach a log.
          console.warn('[emulator] could not copy the simulator pasteboard to this computer')
        })
      } while (changedWhileReading && !stopped)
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
