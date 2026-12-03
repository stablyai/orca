import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../shared/workspace-layout/layout-owner-switch'
import { formatLayoutOwnerArgument } from '../../shared/workspace-layout/layout-owner-startup'
import { MAIN_WINDOW_KEY } from '../../shared/window-ownership/window-claims'
import {
  formatWindowIdentityArguments,
  type PreloadAppWindowKind
} from '../../shared/window-ownership/window-ownership-ipc-types'
import { wslHostsWindowArguments } from '../wsl/host-lifecycle/wsl-host-gate'

/** Argv every window on the shared preload needs from birth; the sandboxed renderer can read neither env nor disk. */
export function sharedPreloadWindowArguments(identity?: {
  windowKey: string
  windowKind: PreloadAppWindowKind
}): string[] {
  const windowKey = identity?.windowKey ?? MAIN_WINDOW_KEY
  const windowKind = identity?.windowKind ?? 'main'
  return [
    formatLayoutOwnerArgument(ORCA_LAYOUT_OWNER_IS_MAIN ? 'main' : 'window'),
    ...formatWindowIdentityArguments(windowKey, windowKind),
    ...wslHostsWindowArguments()
  ]
}
