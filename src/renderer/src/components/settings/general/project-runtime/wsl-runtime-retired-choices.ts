// Where WSL hosts can take new work, Orca no longer offers WSL as a runtime for Windows projects: the
// bridge that served it is going away, and agents in WSL run on a WSL host instead. A project or
// default already on WSL keeps showing it and keeps working; leaving it is one-way, so the pickers
// confirm first. Stored values never change on their own. With the user's WSL hosts switch
// off the pickers do the same and say to turn it on.
import type {
  GlobalWindowsRuntimeDefault,
  LocalWindowsRuntimePreference
} from '../../../../../../shared/execution-host/project-runtime-preference'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'

type ProjectRuntimeKind = LocalWindowsRuntimePreference['kind']

/** Whether the default runtime setting lists WSL: always while retired is off, else only as the saved value. */
export function defaultRuntimeOffersWsl(
  saved: GlobalWindowsRuntimeDefault,
  retired: boolean
): boolean {
  return !retired || saved.kind === 'wsl'
}

/** True when switching the default away from WSL can't be undone in the picker. */
export function defaultLeavesWslForGood(
  saved: GlobalWindowsRuntimeDefault,
  next: GlobalWindowsRuntimeDefault['kind'],
  retired: boolean
): boolean {
  return retired && saved.kind === 'wsl' && next !== 'wsl'
}

/** The project runtime choices to list; once retired, a choice that would put it on WSL again is gone. */
export function projectRuntimeChoices(
  saved: LocalWindowsRuntimePreference,
  globalDefault: GlobalWindowsRuntimeDefault,
  retired: boolean
): ReadonlySet<ProjectRuntimeKind> {
  if (!retired) {
    return new Set<ProjectRuntimeKind>(['inherit-global', 'windows-host', 'wsl'])
  }
  const choices = new Set<ProjectRuntimeKind>(['windows-host'])
  // "Default (WSL)" is WSL too, unless the project already inherits it.
  if (globalDefault.kind !== 'wsl' || saved.kind === 'inherit-global') {
    choices.add('inherit-global')
  }
  if (saved.kind === 'wsl') {
    choices.add('wsl')
  }
  return choices
}

/** True when the saved WSL choice (its own, or the inherited default) would not be offered again. */
export function projectLeavesWslForGood(
  saved: LocalWindowsRuntimePreference,
  next: LocalWindowsRuntimePreference,
  globalDefault: GlobalWindowsRuntimeDefault,
  retired: boolean
): boolean {
  const onWsl =
    saved.kind === 'wsl' || (saved.kind === 'inherit-global' && globalDefault.kind === 'wsl')
  return retired && onWsl && !projectRuntimeChoices(next, globalDefault, retired).has(saved.kind)
}

/** Where WSL went: shown wherever the WSL choice is no longer offered. */
export function wslRuntimeRetiredHint(t: Translate = translate, hostsOn = true): string {
  return hostsOn
    ? t('wslRuntimeRetired.hint', 'To run agents in WSL, add the project on its WSL host instead.')
    : t(
        'wslRuntimeRetired.hintHostsOff',
        'To run agents in WSL, turn on WSL hosts, then add the project on its WSL host.'
      )
}

/** The confirm before leaving WSL; the global default's also names the projects that inherit it. */
export function wslRuntimeLeaveCopy(
  scope: 'project' | 'default',
  t: Translate = translate,
  hostsOn = true
): string {
  if (!hostsOn) {
    return scope === 'project'
      ? t(
          'wslRuntimeRetired.leaveProjectHostsOff',
          "WSL can't be selected again. To use WSL for this project later, turn on WSL hosts, then add the project on its WSL host."
        )
      : t(
          'wslRuntimeRetired.leaveDefaultHostsOff',
          "WSL can't be selected again. To use WSL later, turn on WSL hosts, then add projects on their WSL host. Projects that use the default also leave WSL."
        )
  }
  return scope === 'project'
    ? t(
        'wslRuntimeRetired.leaveProject',
        "WSL can't be selected again; you can add the project on its WSL host instead."
      )
    : t(
        'wslRuntimeRetired.leaveDefault',
        "WSL can't be selected again; you can add projects on their WSL host instead. Projects that use the default also leave WSL."
      )
}
