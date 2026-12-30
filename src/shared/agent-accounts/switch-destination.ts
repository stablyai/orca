import { parseWslUncPath } from '../file-access/wsl-paths'

export type SwitchDestinationAccount = {
  id: string
  managedAuthRuntime?: 'host' | 'wsl'
  managedHomeRuntime?: 'host' | 'wsl'
  managedHomePath?: string
}

/** Why automatic switching may not move this host onto a saved account; undefined when it may.
 *  Every automatic picker and every "a switch is possible" hint asks this one question. */
export function switchDestinationBlock(
  account: SwitchDestinationAccount,
  paused: ReadonlySet<string>
): 'other-runtime' | 'paused' | undefined {
  if (
    (account.managedAuthRuntime ?? account.managedHomeRuntime) === 'wsl' ||
    (account.managedHomePath !== undefined && parseWslUncPath(account.managedHomePath))
  ) {
    return 'other-runtime'
  }
  return paused.has(account.id) ? 'paused' : undefined
}

/** Whether any saved account other than the active one may take over. A paused active account
 *  can still be switched away from; it only stops being a destination. */
export function hasSwitchDestination(
  accounts: readonly SwitchDestinationAccount[],
  activeId: string | null | undefined,
  paused: ReadonlySet<string>
): boolean {
  return accounts.some((a) => a.id !== activeId && !switchDestinationBlock(a, paused))
}
