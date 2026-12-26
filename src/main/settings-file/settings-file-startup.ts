import { withTimeout } from '../../shared/concurrency/promise-timeout-fallback'
import type { Store } from '../persistence/loading-store/store'
import { resolveSettingsFilePath } from './settings-file-path'
import { reportSettingsFile, settingsFileEnabled } from './settings-file-rollout'
import { SettingsFileService } from './settings-file-service'

// The watcher child is busy with workspaces at launch; the first refresh covers the gap.
const WATCH_DELAY_MS = 5_000
const START_TIMEOUT_MS = 3_000
const CLOSE_TIMEOUT_MS = 1_000

const services = new WeakMap<object, SettingsFileService>()

export function settingsFileFor(store: Store): SettingsFileService | undefined {
  return services.get(store)
}

/** Writes the last changes before the profile closes; what misses the deadline stays pending. */
export async function closeSettingsFile(store: object): Promise<void> {
  const closing = services.get(store)?.close()
  if (closing) {
    await withTimeout(
      closing.catch(() => {}),
      CLOSE_TIMEOUT_MS,
      undefined
    )
  }
}

/** Runs before any window or client reads settings. A failure never blocks launch. */
export async function startSettingsFile(
  store: Store,
  userDataPath: string,
  profileId?: string
): Promise<void> {
  const enabled = await settingsFileEnabled(store)
  if (!enabled && !store.getSettings().settingsFileState) {
    return
  }
  const service = new SettingsFileService(store, resolveSettingsFilePath(userDataPath, profileId))
  if (!enabled) {
    service.pause()
    return
  }
  services.set(store, service)
  const started = service
    .start()
    .catch((error: unknown) => console.error('[settings-file] Failed to load settings:', error))
  // A stalled network home folder must not hold the first window; the file still applies later.
  await withTimeout(started, START_TIMEOUT_MS, undefined)
  setTimeout(() => {
    void service
      .startWatching()
      .then(() => service.refresh())
      .then(() => reportSettingsFile(service.getStatus()))
      .catch(() => {})
  }, WATCH_DELAY_MS).unref?.()
}
