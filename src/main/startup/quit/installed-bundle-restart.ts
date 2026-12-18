import { recordDurableCrashBreadcrumb } from '../../crash-reporting/breadcrumbs/durable-crash-breadcrumb'
import {
  isNativeUpdateInstallUnderWay,
  isQuittingForUpdate
} from '../../updater/updater-service-slot'
import { isSystemSessionEnding } from '../../crash-reporting/process-exits/expected-teardown-state'
import { mainProcessState as state } from '../main-process-state'
import { quitForRegisteredRelaunch, relaunchApp } from './app-relaunch'
import {
  createInstalledBundleRestartGate,
  type InstalledBundleTerminalKind
} from './installed-bundle-restart-gate'
import { inspectInstalledBundleForRecovery } from './installed-bundle-replacement'

type TerminalPromptHandler = (kind: InstalledBundleTerminalKind) => Promise<void>
let terminalPromptHandler: TerminalPromptHandler | null = null

/** Registered eagerly by main-window-controller so missing app.asar never needs a lazy import. */
export function setInstalledBundleTerminalPromptHandler(
  handler: TerminalPromptHandler | null
): void {
  terminalPromptHandler = handler
}

export function isQuittingOrUpdating(): boolean {
  return (
    state.isQuitting ||
    isQuittingForUpdate() ||
    isNativeUpdateInstallUnderWay() ||
    isSystemSessionEnding()
  )
}

export const installedBundleRestart = createInstalledBundleRestartGate({
  inspectInstalledBundle: () => inspectInstalledBundleForRecovery(),
  isQuitting: isQuittingOrUpdating,
  registerRelaunch: () => relaunchApp('installed-bundle-replaced'),
  // Late-bound so modules that only import the quit path do not read app-relaunch at load.
  quitForRelaunch: () => quitForRegisteredRelaunch(),
  showTerminalPrompt: (kind) => terminalPromptHandler?.(kind) ?? Promise.resolve(),
  recordRendererExitBreadcrumb: (verdict) =>
    recordDurableCrashBreadcrumb(`renderer_gone_installed_bundle_${verdict}`)
})
