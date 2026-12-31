import {
  BACKEND_DOCUMENT_IPC_ARGUMENT,
  BACKEND_PREVIEW_ARGUMENT,
  BACKEND_OWNER_ARGUMENT,
  isDesktopCoreOwnerBackend
} from '../../shared/backend/desktop-core-owner-switch'
import { BUN_AOT_RUNTIME_ACTIVE_ARGUMENT } from '../../shared/runtime/bun-aot-runtime-contract'
import {
  resolveDesktopBunAotRuntimePath,
  resolveDevBunAotCoreRuntimePath
} from '../../shared/runtime/desktop-bun-aot-runtime'
import { formatSystemHourCycleArgument } from '#shared/i18n/system-hour-cycle'
import { mainProcessState as state } from '../startup/main-process-state'
import { wslHostsWindowArguments } from '../wsl/host-lifecycle/wsl-host-gate'
import { readSystemHourCycle } from './desktop-integration/system-hour-cycle'

/** Argv every window on the shared preload needs from birth; the sandboxed renderer can read neither env nor disk. */
export function sharedPreloadWindowArguments(fullWindow = false, dashboard = false): string[] {
  const backend = isDesktopCoreOwnerBackend() && !state.isServeMode
  const hourCycle = readSystemHourCycle()
  return [
    ...wslHostsWindowArguments(),
    ...(hourCycle ? [formatSystemHourCycleArgument(hourCycle)] : []),
    ...(backend ? [BACKEND_OWNER_ARGUMENT] : []),
    ...(backend && (fullWindow || dashboard) && !resolveDevBunAotCoreRuntimePath()
      ? [fullWindow ? BACKEND_DOCUMENT_IPC_ARGUMENT : BACKEND_PREVIEW_ARGUMENT]
      : []),
    ...(resolveDesktopBunAotRuntimePath() !== null ? [BUN_AOT_RUNTIME_ACTIVE_ARGUMENT] : [])
  ]
}
