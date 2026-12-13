import { getGenericUpdateFeedOptions } from '../updater-generic-feed-options'
import type { OneHopAutoUpdater, OneHopRunnerDeps } from './types'

export function raceWithSignal<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(new Error('Aborted'))
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(new Error('Aborted'))
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      }
    )
  })
}

export function errorDetail(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 200)
}

export async function configureOneHopAutoUpdater(
  deps: OneHopRunnerDeps,
  feedUrl: string,
  includePrerelease: boolean
): Promise<OneHopAutoUpdater> {
  const updater = deps.loadAutoUpdater()
  updater.autoDownload = false
  updater.allowDowngrade = false
  updater.disableDifferentialDownload = false
  updater.autoInstallOnAppQuit = false
  updater.autoRunAppAfterInstall = true
  updater.allowPrerelease = includePrerelease
  updater.logger = deps.createUpdaterLogger()
  const installDirectory = await deps.resolveInstallDirectory()
  if (installDirectory) {
    updater.setInstallDirectory?.(installDirectory)
  }
  // Security: never override verifyUpdateCodeSignature; electron-updater's Authenticode check stays enforced.
  updater.setFeedURL(
    getGenericUpdateFeedOptions(feedUrl, { platform: deps.platform, arch: deps.arch })
  )
  return updater
}

export function invokeSilentInstallAndAwaitQuit(
  deps: OneHopRunnerDeps,
  updater: OneHopAutoUpdater,
  handoffTimeoutMs: number,
  setErrorSink: (sink: ((message: string) => void) | null) => void
): Promise<{ committed: boolean; error: string | null }> {
  return new Promise((resolve) => {
    let settled = false
    let error: string | null = null
    let handoffTimer: ReturnType<typeof setTimeout> | null = null
    const unsubscribeBeforeQuit = deps.subscribeBeforeQuit(() => finish(true))
    const finish = (committed: boolean): void => {
      if (settled) {
        return
      }
      settled = true
      setErrorSink(null)
      unsubscribeBeforeQuit()
      if (handoffTimer) {
        clearTimeout(handoffTimer)
        handoffTimer = null
      }
      resolve({ committed, error })
    }
    setErrorSink((message) => {
      error = message
      finish(false)
    })
    handoffTimer = setTimeout(() => finish(false), handoffTimeoutMs)
    handoffTimer.unref?.()

    deps.setStartupUpdateInstallInProgress(true)
    deps.armExitWatchdog()
    try {
      // Silent (/S) + forceRunAfter (--force-run) so NSIS replaces B quietly and relaunches X.
      updater.quitAndInstall(true, true)
    } catch (err) {
      error = errorDetail(err)
      finish(false)
    }
  })
}
