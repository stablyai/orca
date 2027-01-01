import type { BuiltInWindowsTerminalShell } from '#shared/shell/launch/windows-terminal-shell'
import {
  getRuntimePathBasename,
  isWindowsAbsolutePathLike
} from '#shared/file-access/cross-platform-path'
import { isWslShellName } from '#shared/shell/launch/local-windows-terminal-runtime'
import { WINDOWS_GIT_BASH_SHELL } from '#shared/shell/launch/windows-terminal-shell'
import { listWindowsTerminalShellChoices } from '#shared/shell/launch/windows-terminal-shell-choices'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { getProjectRuntimeShellMenuMode } from '../model/use-tab-bar-runtime-model'

export type WindowsShellMenuEntry = {
  label: string
  /** Omit the override to run the saved default through the same action as Ctrl+T. */
  shell?: BuiltInWindowsTerminalShell
}

export function buildWindowsShellMenuEntries(
  {
    showWindowsShellMenu,
    hasShellLauncher,
    projectRuntimeShellMenuMode,
    defaultWindowsShell,
    gitBashAvailable,
    wslAvailable
  }: {
    showWindowsShellMenu: boolean
    hasShellLauncher: boolean
    projectRuntimeShellMenuMode: ReturnType<typeof getProjectRuntimeShellMenuMode>
    defaultWindowsShell: string
    gitBashAvailable: boolean
    wslAvailable: boolean
  },
  t: Translate = translate
): WindowsShellMenuEntry[] | undefined {
  if (!showWindowsShellMenu || !hasShellLauncher) {
    return undefined
  }
  const entries = windowsShellMenuEntriesFor(
    listWindowsTerminalShellChoices({
      defaultWindowsShell,
      gitBashAvailable,
      wslAvailable,
      includeHostShells: projectRuntimeShellMenuMode !== 'wsl',
      includeWslShell: projectRuntimeShellMenuMode !== 'host'
    }),
    t
  )
  if (
    entries &&
    projectRuntimeShellMenuMode !== 'wsl' &&
    isWindowsAbsolutePathLike(defaultWindowsShell) &&
    /\.exe$/i.test(defaultWindowsShell) &&
    !isWslShellName(defaultWindowsShell)
  ) {
    const label = getRuntimePathBasename(defaultWindowsShell, 'windows').slice(0, -4)
    if (label) {
      entries.unshift({ label })
    }
  }
  return entries
}

/** Menu entries for `shells`, default first; undefined for none, so the menu keeps New Terminal. */
export function windowsShellMenuEntriesFor(
  shells: readonly BuiltInWindowsTerminalShell[],
  t: Translate = translate
): WindowsShellMenuEntry[] | undefined {
  const labels: Record<BuiltInWindowsTerminalShell, string> = {
    'powershell.exe': t('auto.components.tab.bar.TabBar.2148f65e04', 'PowerShell'),
    'cmd.exe': t('auto.components.tab.bar.TabBar.1a8af49530', 'CMD Prompt'),
    [WINDOWS_GIT_BASH_SHELL]: t('auto.components.tab.bar.TabBar.efb33546ff', 'Git Bash'),
    'wsl.exe': t('auto.components.tab.bar.TabBar.d1afac112b', 'WSL')
  }
  return shells.length === 0 ? undefined : shells.map((shell) => ({ label: labels[shell], shell }))
}
