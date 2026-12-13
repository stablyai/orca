import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../shared/workspace-layout/layout-owner-switch'
import { formatLayoutOwnerArgument } from '../../shared/workspace-layout/layout-owner-startup'
import { wslHostsWindowArguments } from '../wsl/host-lifecycle/wsl-host-gate'

/** Substituted by the dark builds (config/dark-build-switches.cjs); undeclared elsewhere. */
declare const ORCA_LAYOUT_OWNER: 'window' | 'main' | undefined

/** Argv every window on the shared preload needs from birth; the sandboxed renderer can read neither env nor disk. */
export function sharedPreloadWindowArguments(): string[] {
  // oxlint-disable-next-line unicorn/no-typeof-undefined -- undeclared outside dark builds; a bare read throws.
  if (typeof ORCA_LAYOUT_OWNER === 'undefined' || ORCA_LAYOUT_OWNER !== 'main') {
    return wslHostsWindowArguments()
  }
  return [
    formatLayoutOwnerArgument(ORCA_LAYOUT_OWNER_IS_MAIN ? 'main' : 'window'),
    ...wslHostsWindowArguments()
  ]
}
