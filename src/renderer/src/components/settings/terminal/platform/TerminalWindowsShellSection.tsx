import {
  getTerminalWindowsPowershellImplementationSearchEntry,
  getTerminalWindowsShellSearchEntry
} from './terminal-windows-search'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import { WINDOWS_GIT_BASH_SHELL } from '../../../../../../shared/shell/launch/windows-terminal-shell'
import { SettingsRow, SettingsSegmentedControl } from '../../form-controls/SettingsFormControls'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { useTranslate } from '@/i18n/use-translate'
import { openAppHttpLinkFromAnchor } from '@/lib/browser/navigation/app-http-link-open'
import { ShellIcon } from '../../../terminal/shells/ShellIcon'
import { SettingsGroup } from '../../section-layout/SettingsGroup'

type TerminalWindowsShellSectionProps = {
  updateSettings: (updates: Partial<GlobalSettings>) => void
  windowsShell: string
  powerShellImplementation?: GlobalSettings['terminalWindowsPowerShellImplementation']
  pwshAvailable?: boolean
  gitBashAvailable: boolean
}

function windowsShellLabel(shell: string, label: string): React.JSX.Element {
  return (
    <span className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap">
      <ShellIcon shell={shell} size={12} />
      <span>{label}</span>
    </span>
  )
}

export function TerminalWindowsShellSection({
  updateSettings,
  windowsShell,
  powerShellImplementation = 'auto',
  pwshAvailable = false,
  gitBashAvailable
}: TerminalWindowsShellSectionProps): React.JSX.Element {
  const t = useTranslate()
  const windowsPowerShellEntries = getTerminalWindowsPowershellImplementationSearchEntry()
  const powerShell = t('auto.components.settings.TerminalPane.eb7fc4d98a', 'PowerShell')
  const usesPwsh = pwshAvailable && powerShellImplementation !== 'powershell.exe'
  const powerShellLabel = usesPwsh ? `${powerShell} (pwsh)` : powerShell
  const showGitBashOption = gitBashAvailable || windowsShell === WINDOWS_GIT_BASH_SHELL
  // New WSL choices need a distro; retain only existing WSL defaults here.
  const showWslOption = windowsShell === 'wsl.exe'

  return (
    <SettingsGroup
      key="windows-shell"
      title={t('auto.components.settings.TerminalPane.5aab473c7e', 'Windows shell')}
      description={t(
        'auto.components.settings.TerminalPane.a55eee649f',
        'Default shell for new terminal panes on Windows.'
      )}
    >
      <SearchableSetting
        className="@container"
        title={t('auto.components.settings.TerminalPane.e9c84d0338', 'Default shell')}
        description={t(
          'auto.components.settings.TerminalPane.bd68f3170d',
          'Choose the default shell for new terminal panes on Windows.'
        )}
        keywords={getTerminalWindowsShellSearchEntry()[0].keywords}
      >
        <SettingsRow
          className="flex-col items-stretch @lg:flex-row @lg:items-center"
          label={t('auto.components.settings.TerminalPane.e9c84d0338', 'Default shell')}
          description={t(
            'auto.components.settings.TerminalPane.09bf02de9a',
            'Applies to new terminal panes.'
          )}
          control={
            <SettingsSegmentedControl
              size="sm"
              equalWidth
              wrap
              ariaLabel={t('auto.components.settings.TerminalPane.e9c84d0338', 'Default shell')}
              value={windowsShell}
              onChange={(value) => updateSettings({ terminalWindowsShell: value })}
              options={[
                {
                  value: 'powershell.exe',
                  label: windowsShellLabel('powershell.exe', powerShellLabel),
                  ariaLabel: powerShellLabel
                },
                {
                  value: 'cmd.exe',
                  label: windowsShellLabel(
                    'cmd.exe',
                    t('auto.components.settings.TerminalPane.0f1b8669e6', 'Command Prompt')
                  ),
                  ariaLabel: t('auto.components.settings.TerminalPane.0f1b8669e6', 'Command Prompt')
                },
                ...(showGitBashOption
                  ? [
                      {
                        value: WINDOWS_GIT_BASH_SHELL,
                        label: windowsShellLabel(
                          WINDOWS_GIT_BASH_SHELL,
                          t('auto.components.settings.TerminalPane.f61ac77f16', 'Git Bash')
                        ),
                        ariaLabel: t(
                          'auto.components.settings.TerminalPane.f61ac77f16',
                          'Git Bash'
                        ),
                        disabled: !gitBashAvailable
                      }
                    ]
                  : []),
                ...(showWslOption
                  ? [
                      {
                        value: 'wsl.exe',
                        label: windowsShellLabel(
                          'wsl.exe',
                          t('auto.components.settings.TerminalPane.b637dd57a7', 'WSL')
                        ),
                        ariaLabel: t('auto.components.settings.TerminalPane.b637dd57a7', 'WSL'),
                        disabled: true
                      }
                    ]
                  : [])
              ]}
            />
          }
        />
      </SearchableSetting>
      {windowsShell === 'powershell.exe' ? (
        <SearchableSetting
          title={t('auto.components.settings.TerminalPane.1be0263c55', 'PowerShell version')}
          description={t(
            'auto.components.settings.TerminalPane.3d88af864d',
            'Choose Windows PowerShell or PowerShell 7+ for new PowerShell panes.'
          )}
          keywords={windowsPowerShellEntries[0]?.keywords}
        >
          <SettingsRow
            alignTop
            label={t('auto.components.settings.TerminalPane.1be0263c55', 'PowerShell version')}
            description={
              pwshAvailable ? (
                t(
                  'auto.components.settings.TerminalPane.5ed5c95344',
                  'Choose between Windows PowerShell and PowerShell 7+ for new terminal panes.'
                )
              ) : (
                <>
                  {t(
                    'auto.components.settings.TerminalPane.a016ffbeed',
                    'Auto uses PowerShell 7+ if installed, otherwise Windows PowerShell.'
                  )}{' '}
                  <a
                    href="https://github.com/PowerShell/PowerShell/releases/latest"
                    target="_blank"
                    onClick={openAppHttpLinkFromAnchor}
                    rel="noopener noreferrer"
                    className="underline hover:text-foreground"
                  >
                    {t(
                      'auto.components.settings.TerminalPane.822f62ddcd',
                      'Download PowerShell 7+'
                    )}
                  </a>
                  .
                </>
              )
            }
            control={
              <SettingsSegmentedControl
                ariaLabel={t(
                  'auto.components.settings.TerminalPane.1be0263c55',
                  'PowerShell version'
                )}
                value={powerShellImplementation}
                onChange={(value) =>
                  updateSettings({ terminalWindowsPowerShellImplementation: value })
                }
                options={[
                  {
                    value: 'auto',
                    label: t('auto.components.settings.TerminalPane.43c2ff7b0e', 'Auto')
                  },
                  {
                    value: 'powershell.exe',
                    label: t(
                      'auto.components.settings.TerminalPane.d26174e1dd',
                      'Windows PowerShell'
                    )
                  },
                  {
                    value: 'pwsh.exe',
                    label: t('auto.components.settings.TerminalPane.96be03b8eb', 'PowerShell 7+'),
                    disabled: !pwshAvailable
                  }
                ]}
              />
            }
          />
        </SearchableSetting>
      ) : null}
    </SettingsGroup>
  )
}
