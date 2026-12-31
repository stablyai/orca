import { app } from 'electron'
import type { CrashReportBreadcrumbData } from '#shared/crash-reporting/crash-reporting'
import { recordDurableCrashBreadcrumb } from '../../crash-reporting/breadcrumbs/durable-crash-breadcrumb'
import { runWithLaunchPath } from '../../shell-environment/hydrate-shell-path'
import { getWindowsAdministratorRelaunchOptions } from './windows-administrator-restart'
import { relaunchWithoutNoNewPrivs } from './relaunch-without-no-new-privs'
import { BACKGROUND_OPEN_ARG } from '#shared/app-lifecycle/launch/background-open-argv'
import { WILL_QUIT_TEARDOWN_DEADLINE_MS } from '#shared/app-lifecycle/shutdown/quit-teardown-deadline'
import { writeRuntimeRestartMarker } from '../../runtime/rpc/server/runtime-restart-marker-file'
import { getCanonicalUserDataPath } from '../../persistence/loading-store/user-data-path'
import type { Store } from '../../persistence/loading-store/store'
import { withinProfilePersistenceDeadline } from '../../orca-profiles/storage/profile-persistence-deadline'
import { quitProcess } from './process-quit-request'
import { stopSpeechBeforeExit } from './speech-quit-shutdown'

type BeforeRelaunch = (reason?: 'windows-administrator') => void | Promise<void>
let beforeRelaunchHook: BeforeRelaunch | undefined
export let relaunchPending = false

export function setBeforeRelaunchHook(hook: BeforeRelaunch | undefined): void {
  beforeRelaunchHook = hook
}

/** Restart through normal quit so daemon terminals survive for reattachment; main-owned prompts share this with app:restart. */
export async function restartApp(
  reason: AppRelaunchReason,
  options?: Electron.RelaunchOptions
): Promise<void> {
  if (reason === 'windows-administrator') {
    // Once Electron registers the launcher, even a later unrelated quit would elevate.
    if (!beforeRelaunchHook || !options) {
      throw new Error('Administrator restart is unavailable.')
    }
    await beforeRelaunchHook(reason)
    relaunchApp(reason, undefined, options)
    await quitAfterRestartPreparation()
    return
  }
  relaunchApp(reason)
  await quitForRegisteredRelaunch()
}

/** Second half of restartApp, for callers that registered their relaunch already. */
export async function quitForRegisteredRelaunch(): Promise<void> {
  await runBeforeRelaunchCleanup(beforeRelaunchHook)
  await quitAfterRestartPreparation()
}

async function quitAfterRestartPreparation(): Promise<void> {
  await announceRuntimeRelaunch()
  // Normal quit flushes daemon checkpoints and telemetry.
  setTimeout(quitProcess, 150)
}

export type AppRelaunchReason =
  | 'admin-restart'
  | 'gpu-fallback'
  | 'installed-bundle-replaced'
  | 'profile-switch'
  | 'profile-transfer'
  | 'renderer-launch-failed'
  | 'renderer-request'
  | 'window-unresponsive'
  | 'windows-administrator'
  | 'wsl-drive-conversion'
  | 'distro-worktree-move'

export function relaunchApp(
  reason: AppRelaunchReason,
  data?: CrashReportBreadcrumbData,
  options?: Electron.RelaunchOptions
): void {
  // Persist the cause before relaunch can exit this process.
  recordDurableCrashBreadcrumb(
    'app_relaunch_requested',
    { ...data, reason },
    undefined,
    undefined,
    'sync'
  )
  try {
    if (!runWithLaunchPath(() => relaunchWithoutNoNewPrivs(options ?? defaultRelaunchOptions()))) {
      throw new Error('Orca could not register the relaunch')
    }
    relaunchPending = true
    app.once('before-quit', () => (relaunchPending = false))
  } catch (error) {
    const cause = error instanceof Error ? error.name : typeof error
    recordDurableCrashBreadcrumb('app_relaunch_failed', { reason }, cause, undefined, 'sync')
    throw error
  }
}

/** For restarts that quit either way; false when no relaunch is registered, which is already recorded. */
export function relaunchAppIfPossible(
  reason: AppRelaunchReason,
  data?: CrashReportBreadcrumbData
): boolean {
  try {
    relaunchApp(reason, data)
    return true
  } catch {
    // relaunchApp recorded app_relaunch_failed.
    return false
  }
}

/** Commits a relaunch that relaunchApp already registered. */
export function scheduleAppRelaunchExit(
  store: Pick<Store, 'flushPendingOrThrowAsync'>,
  beforeExit: () => void
): void {
  setTimeout(async () => {
    await runBeforeRelaunchCleanup(beforeExit)
    // app.exit skips will-quit, which stops it on a normal quit; before the save, so the save stays last.
    await stopSpeechBeforeExit()
    // The relay can accept settings writes between the preflight save and the committed fence.
    await runBeforeRelaunchCleanup(() =>
      withinProfilePersistenceDeadline(
        (signal) =>
          store.flushPendingOrThrowAsync({
            drainToStableGeneration: false,
            trackedOnly: true,
            signal
          }),
        WILL_QUIT_TEARDOWN_DEADLINE_MS
      )
    )
    app.exit(0)
  }, 150)
}

// The user restarted Orca, so the new window comes forward even when `orca open` started this one.
function defaultRelaunchOptions(): Electron.RelaunchOptions | undefined {
  const administrator = getWindowsAdministratorRelaunchOptions()
  if (!administrator && !process.argv.includes(BACKGROUND_OPEN_ARG)) {
    return undefined
  }
  const args = administrator?.args ?? process.argv.slice(1)
  return { ...administrator, args: args.filter((arg) => arg !== BACKGROUND_OPEN_ARG) }
}

/** Same-profile relaunches only: CLI callers in surviving terminals then wait instead of reopening Orca. */
export async function announceRuntimeRelaunch(): Promise<void> {
  await writeRuntimeRestartMarker(getCanonicalUserDataPath(), 'relaunch')
}

export async function runBeforeRelaunchCleanup(
  onBeforeRelaunch?: () => void | Promise<void>
): Promise<void> {
  try {
    await onBeforeRelaunch?.()
  } catch (error) {
    // Cleanup must not block relaunch; log only error.name to keep secrets out of logs.
    console.warn(
      '[app] Pre-relaunch cleanup failed; continuing relaunch:',
      error instanceof Error ? error.name : typeof error
    )
  }
}
