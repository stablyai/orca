import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { PostHog } from 'posthog-node'
import { getAppEnvironment, hasAppEnvironment } from '#shared/app-lifecycle/app-environment'
import type { ClaudeWindowsLoginStore } from '#shared/telemetry/schemas/telemetry-app-event-schemas'
import { readClaudeWindowsLoginStore } from './claude-windows-login-props'
import { appOpenedSettingProps } from './app-opened-setting-props'
import {
  readLinuxAppOpenedProps,
  stripNonLinuxAppOpenedProps,
  type LinuxAppOpenedProps
} from './linux-platform-props'
import { isAutomaticSwitchingOn } from '#shared/settings/automatic-account-switching'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { EventName } from '#shared/telemetry/telemetry-event-classification'
import type { Store } from '../persistence/loading-store/store'

type WindowsSigningProvider = 'signpath' | 'azure' | 'unsigned'

let memoizedRead: Promise<WindowsSigningProvider> | undefined

function parseWindowsSigningProvider(raw: unknown): WindowsSigningProvider {
  return raw === 'signpath' || raw === 'azure' || raw === 'unsigned' ? raw : 'unsigned'
}

async function readMarker(appPath: string | null): Promise<WindowsSigningProvider> {
  if (!appPath) {
    return 'unsigned'
  }
  try {
    const parsed: unknown = JSON.parse(await readFile(join(appPath, 'package.json'), 'utf8'))
    if (parsed && typeof parsed === 'object' && 'orcaSigningProvider' in parsed) {
      return parseWindowsSigningProvider(parsed.orcaSigningProvider)
    }
  } catch {
    // Missing or unreadable packaged metadata falls back to unsigned.
  }
  return 'unsigned'
}

/** Memoised async read of the build-time Windows signing marker in app.asar/package.json. */
export function readWindowsSigningProvider(options?: {
  platform?: NodeJS.Platform
  appPath?: string | null
}): Promise<WindowsSigningProvider | undefined> {
  const platform = options?.platform ?? process.platform
  if (platform !== 'win32') {
    return Promise.resolve(undefined)
  }
  if (options && 'appPath' in options) {
    return readMarker(options.appPath ?? null)
  }
  if (!memoizedRead) {
    const appEnv = hasAppEnvironment() ? getAppEnvironment() : null
    const appPath = typeof appEnv?.getAppPath === 'function' ? appEnv.getAppPath() : null
    memoizedRead = readMarker(appPath)
  }
  return memoizedRead
}

/** Strips renderer-supplied Windows facts off Windows so callers cannot spoof them. */
export function stripNonWindowsSigningProvider(
  props: Readonly<Record<string, unknown>>,
  platform: NodeJS.Platform = process.platform
): Record<string, unknown> {
  const { signing_provider: _signing, claude_windows_login_store: _login, ...rest } = props
  return platform === 'win32' ? { ...props } : rest
}

export function mergeCaptureProps(
  name: EventName,
  callerProps: Readonly<Record<string, unknown>>,
  settings: GlobalSettings,
  store: Store,
  sampleRate: number
): Readonly<Record<string, unknown>> {
  if (name === 'app_opened') {
    return {
      ...stripNonLinuxAppOpenedProps(stripNonWindowsSigningProvider(callerProps)),
      ...appOpenedSettingProps(settings),
      activity_bar_position: store.getActivityBarPosition() === 'side' ? 'side' : 'top'
    }
  }
  if (name === 'antigravity_access_suspended') {
    return {
      ...callerProps,
      automatic_switching: isAutomaticSwitchingOn(settings, 'antigravity')
    }
  }
  return sampleRate < 1 ? { ...callerProps, sample_rate: sampleRate } : callerProps
}

type AppOpenedPlatformProps = Partial<LinuxAppOpenedProps> & {
  signing_provider?: WindowsSigningProvider
  claude_windows_login_store?: ClaudeWindowsLoginStore
}

function withAppOpenedPlatformProps(emit: (extra: AppOpenedPlatformProps) => void): void {
  if (process.platform === 'win32') {
    void Promise.all([readWindowsSigningProvider(), readClaudeWindowsLoginStore()]).then(
      ([provider, store]) =>
        emit({
          ...(provider ? { signing_provider: provider } : {}),
          ...(store ? { claude_windows_login_store: store } : {})
        })
    )
    return
  }
  if (process.platform === 'linux') {
    void readLinuxAppOpenedProps().then((linuxProps) => emit(linuxProps ?? {}))
    return
  }
  emit({})
}

/** Coordinates once-per-session async app_opened dispatch with a synchronous pre-shutdown fallback. */
export function createAppOpenedTracker(
  emit: (platformProps: AppOpenedPlatformProps) => boolean,
  isShuttingDown: () => boolean
): { trackOnce: () => void; flushPending: () => void; reset: () => void } {
  let tracked = false
  let pending: (() => void) | null = null

  const run = (platformProps: AppOpenedPlatformProps): void => {
    if (isShuttingDown() || tracked) {
      return
    }
    tracked = emit(platformProps)
  }

  return {
    trackOnce: () => {
      if (isShuttingDown() || tracked || pending) {
        return
      }
      const flushFallback = (): void => {
        pending = null
        run({})
      }
      pending = flushFallback
      withAppOpenedPlatformProps((platformProps) => {
        if (pending !== flushFallback) {
          return
        }
        pending = null
        run(platformProps)
      })
    },
    flushPending: () => {
      const flush = pending
      pending = null
      flush?.()
    },
    reset: () => {
      tracked = false
      pending = null
    }
  }
}

export function appOpenedEventIdForLaunch(launchId: string): string {
  const bytes = createHash('sha256').update(`app_opened:${launchId}`).digest().subarray(0, 16)
  bytes[6] = (bytes[6]! & 0x0f) | 0x40
  bytes[8] = (bytes[8]! & 0x3f) | 0x80
  const hex = bytes.toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}

export function observeAppOpenedFlush(
  client: PostHog,
  launchId: string,
  expectedUuid: string,
  getStore: () => Store | null,
  isShuttingDown: () => boolean
): () => void {
  let disposed = false
  let stop: (() => void) | null = null
  stop = client.on('flush', (sent: unknown) => {
    if (disposed || !Array.isArray(sent)) {
      return
    }
    const flushedAppOpened = sent.some(
      (msg) =>
        msg !== null &&
        typeof msg === 'object' &&
        'event' in msg &&
        msg.event === 'app_opened' &&
        'uuid' in msg &&
        msg.uuid === expectedUuid
    )
    if (!flushedAppOpened) {
      return
    }
    disposed = true
    stop?.()
    stop = null
    const store = getStore()
    const telemetry = store?.getSettings().telemetry
    if (!store || !telemetry || telemetry.appOpenedLastLaunchId === launchId) {
      return
    }
    try {
      store.updateSettings({ telemetry: { ...telemetry, appOpenedLastLaunchId: launchId } })
      // Shutdown already joins a final profile save after the SDK drains.
      if (!isShuttingDown()) {
        store.parts.flushBarriers.flushTracked()
      }
    } catch (err) {
      console.warn('[telemetry] failed to persist app_opened launch id', err)
    }
  })
  if (disposed) {
    stop()
    stop = null
  }
  return () => {
    disposed = true
    stop?.()
    stop = null
  }
}
