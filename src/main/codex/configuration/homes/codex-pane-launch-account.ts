import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { getCodexSelectionTargetForAccount } from '../../../codex-accounts/account-management/runtime-selection'
import {
  comparableCodexLane,
  getCodexSelectionLaneKey,
  type CodexAccountSelectionTarget
} from '../../../../shared/agent-accounts/codex/codex-selection-lane'
import type {
  CodexPaneAccountRecord,
  CodexPaneHomeRoute
} from './codex-pane-account-registry-types'

type CodexPaneLaunchAccountSettings = Pick<GlobalSettings, 'codexManagedAccounts'>

// The selection can change while a terminal starts; restart prompts must name the home it was given.
export function resolveCodexPaneLaunchAccount(args: {
  launchCodexHomePath: string | null
  systemCodexHomePath: string
  settings: CodexPaneLaunchAccountSettings
  target: CodexAccountSelectionTarget
  /** Names a home no account claims; undefined leaves such a launch unattributed. */
  unclaimedHomeAccountId?: string | null
}): CodexPaneAccountRecord | null {
  const homeRoute = resolveCodexPaneHomeRoute(args)
  const accountId =
    homeRoute === 'real-home'
      ? null
      : (findCodexHomeOwner(args, args.launchCodexHomePath)?.id ?? args.unclaimedHomeAccountId)
  if (accountId === undefined) {
    return null
  }
  return {
    selectionKey: getCodexSelectionLaneKey(args.target),
    accountId,
    homeRoute
  }
}

function resolveCodexPaneHomeRoute(args: {
  launchCodexHomePath: string | null
  systemCodexHomePath: string
  settings: CodexPaneLaunchAccountSettings
  target: CodexAccountSelectionTarget
}): CodexPaneHomeRoute {
  if (
    !args.launchCodexHomePath ||
    normalizeRuntimePathForComparison(args.launchCodexHomePath) ===
      normalizeRuntimePathForComparison(args.systemCodexHomePath)
  ) {
    return 'real-home'
  }
  if (findCodexHomeOwner(args, args.launchCodexHomePath)) {
    return 'account-home'
  }
  if (args.target.runtime === 'wsl') {
    return parseWslUncPath(args.launchCodexHomePath)?.linuxPath.endsWith('/.codex')
      ? 'real-home'
      : 'wsl-home'
  }
  return 'shared-home'
}

function findCodexHomeOwner(
  args: { settings: CodexPaneLaunchAccountSettings; target: CodexAccountSelectionTarget },
  launchHomePath: string | null
) {
  return launchHomePath
    ? args.settings.codexManagedAccounts?.find((account) =>
        accountOwnsCodexHome(account, args.target, launchHomePath)
      )
    : undefined
}

function accountOwnsCodexHome(
  account: NonNullable<CodexPaneLaunchAccountSettings['codexManagedAccounts']>[number],
  target: CodexAccountSelectionTarget,
  launchHomePath: string
): boolean {
  // Host and per-distro WSL selection lanes must not claim each other's homes.
  if (
    comparableCodexLane(getCodexSelectionLaneKey(getCodexSelectionTargetForAccount(account))) !==
    comparableCodexLane(getCodexSelectionLaneKey(target))
  ) {
    return false
  }
  if (
    normalizeRuntimePathForComparison(account.managedHomePath) ===
    normalizeRuntimePathForComparison(launchHomePath)
  ) {
    return true
  }
  const launchWslHome = target.runtime === 'wsl' ? parseWslUncPath(launchHomePath) : null
  const accountDistro = account.wslDistro?.trim()
  const accountLinuxHome = account.wslLinuxHomePath?.trim()
  return Boolean(
    launchWslHome &&
    accountDistro &&
    accountLinuxHome &&
    launchWslHome.distro.toLowerCase() === accountDistro.toLowerCase() &&
    launchWslHome.linuxPath === accountLinuxHome
  )
}
