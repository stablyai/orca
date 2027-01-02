import {
  resolveOrcadBrowserSidecarMode,
  type OrcadBrowserSidecarMode
} from '#shared/remote-runtime/serve-supervisor/orcad-browser-sidecar-config'
import {
  setRuntimeBrowserCommandsFactory,
  setRuntimeBrowserUnavailableCause
} from '../../runtime/browser/installation/runtime-browser-commands-factory'
import { isBrowserEngineSidecarLaunch } from '../../runtime/rpc/callers/browser-engine-sidecar-launch'

/**
 * In Electron `--serve` mode (when not launched as orcad's browser sidecar), honor explicit
 * browser-disable flags/env by clearing preflight's Electron browser factory before recording
 * the `disabled` unavailable cause so callers do not see `desktop_window_unavailable`.
 */
export function disableServeBrowserSidecarIfOff(
  browserSidecar: OrcadBrowserSidecarMode | undefined,
  isSidecarLaunch: boolean = isBrowserEngineSidecarLaunch(),
  env: NodeJS.ProcessEnv = process.env
): boolean {
  if (isSidecarLaunch) {
    return false
  }
  if (resolveOrcadBrowserSidecarMode({ flagMode: browserSidecar, env }) !== 'off') {
    return false
  }
  setRuntimeBrowserCommandsFactory(null)
  setRuntimeBrowserUnavailableCause({ reason: 'disabled' })
  return true
}
