import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { getAppEnvironment, hasAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { appOpenedSettingProps } from './app-opened-setting-props'
import {
  readLinuxAppOpenedProps,
  stripNonLinuxAppOpenedProps,
  type LinuxAppOpenedProps
} from './linux-platform-props'
import type { ActivityBarPosition } from '../../shared/ui-chrome/ui-chrome-types'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'

export type WindowsSigningProvider = 'signpath' | 'azure' | 'unsigned'

let memoizedRead: Promise<WindowsSigningProvider> | undefined

export function parseWindowsSigningProvider(raw: unknown): WindowsSigningProvider {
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

/** Strips renderer-supplied signing_provider off Windows so callers cannot spoof it. */
export function stripNonWindowsSigningProvider(
  props: Readonly<Record<string, unknown>>,
  platform: NodeJS.Platform = process.platform
): Record<string, unknown> {
  if (platform === 'win32' || !('signing_provider' in props)) {
    return { ...props }
  }
  const { signing_provider: _ignored, ...rest } = props
  return rest
}

export function mergeAppOpenedProps(
  callerProps: Readonly<Record<string, unknown>>,
  settings: GlobalSettings,
  activityBarPosition: ActivityBarPosition | undefined
): Record<string, unknown> {
  return {
    ...stripNonLinuxAppOpenedProps(stripNonWindowsSigningProvider(callerProps)),
    ...appOpenedSettingProps(settings),
    activity_bar_position: activityBarPosition === 'side' ? 'side' : 'top'
  }
}

type AppOpenedPlatformProps = Partial<LinuxAppOpenedProps> & {
  signing_provider?: WindowsSigningProvider
}

function withAppOpenedPlatformProps(emit: (extra: AppOpenedPlatformProps) => void): void {
  if (process.platform === 'win32') {
    void readWindowsSigningProvider().then((provider) =>
      emit(provider ? { signing_provider: provider } : {})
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
