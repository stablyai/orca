import {
  BACKEND_OWNER_ARGUMENT,
  ORCA_DESKTOP_CORE_OWNER_IS_BACKEND
} from '../../shared/backend/desktop-core-owner-switch'
import { BUN_AOT_RUNTIME_ACTIVE_ARGUMENT } from '../../shared/runtime/bun-aot-runtime-contract'
import { resolveDesktopBunAotRuntimePath } from '../../shared/runtime/desktop-bun-aot-runtime'
import { mainProcessState as state } from '../startup/main-process-state'
import { wslHostsWindowArguments } from '../wsl/host-lifecycle/wsl-host-gate'
import { isPluginSafeMode } from '../plugins/plugin-safe-mode'
import { PLUGIN_SAFE_MODE_PRELOAD_ARG } from '../../shared/plugins/plugin-safe-mode'

/** Argv every window on the shared preload needs from birth; the sandboxed renderer can read neither env nor disk. */
export function sharedPreloadWindowArguments(): string[] {
  return [
    ...wslHostsWindowArguments(),
    ...(ORCA_DESKTOP_CORE_OWNER_IS_BACKEND && !state.isServeMode ? [BACKEND_OWNER_ARGUMENT] : []),
    ...(resolveDesktopBunAotRuntimePath() !== null ? [BUN_AOT_RUNTIME_ACTIVE_ARGUMENT] : []),
    ...(isPluginSafeMode() ? [PLUGIN_SAFE_MODE_PRELOAD_ARG] : [])
  ]
}
