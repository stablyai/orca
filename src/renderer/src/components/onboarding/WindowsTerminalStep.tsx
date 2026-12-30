import { Check } from 'lucide-react'
import { useCallback, useState } from 'react'
import type { BuiltInWindowsTerminalShell } from '../../../../shared/shell/launch/windows-terminal-shell'
import { WINDOWS_GIT_BASH_SHELL } from '../../../../shared/shell/launch/windows-terminal-shell'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { cn } from '@/lib/class-names'
import { useWindowsTerminalCapabilities } from '@/runtime/hosts/capabilities/windows-terminal-capabilities'
import { SettingsSegmentedControl } from '../settings/form-controls/SettingsFormControls'
import { Collapse } from '@/components/ui/collapse'
import { ShellIcon } from '../terminal/shells/ShellIcon'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import {
  useWslHostServerFilesMissing,
  useWslHostsAcceptNewWork
} from '@/runtime/hosts/wsl/use-wsl-hosts-enabled'
import { OnboardingWslHostRow } from './OnboardingWslHostRow'

type WindowsTerminalStepProps = {
  settings: GlobalSettings | null
  updateSettings: (updates: Partial<GlobalSettings>) => Promise<void> | void
}

type ShellOption = {
  value: BuiltInWindowsTerminalShell
  label: string
  description: string
  disabled?: boolean
}

type RightClickOption = {
  value: 'paste' | 'menu'
  label: string
  description: string
}

const DEFAULT_WSL_DISTRO_VALUE = '__default__'

function normalizeWindowsShell(value: string | null | undefined): BuiltInWindowsTerminalShell {
  if (
    value === 'powershell.exe' ||
    value === 'cmd.exe' ||
    value === 'wsl.exe' ||
    value === WINDOWS_GIT_BASH_SHELL
  ) {
    return value
  }
  return 'powershell.exe'
}

function useDistrosBecomeWslHosts(): boolean {
  const acceptsNewWork = useWslHostsAcceptNewWork()
  const serverFilesMissing = useWslHostServerFilesMissing()
  return acceptsNewWork && !serverFilesMissing
}

export function WindowsTerminalStep({
  settings,
  updateSettings
}: WindowsTerminalStepProps): React.JSX.Element {
  const t = useTranslate()
  const capabilities = useWindowsTerminalCapabilities(Boolean(settings), true)
  const [selectPortalRoot, setSelectPortalRoot] = useState<HTMLElement | null>(null)
  const windowsShell = normalizeWindowsShell(settings?.terminalWindowsShell)
  const selectedWslDistroName = settings?.terminalWindowsWslDistro?.trim() || null
  const selectedWslDistro = selectedWslDistroName || DEFAULT_WSL_DISTRO_VALUE
  const wslDistroOptions =
    selectedWslDistroName && !capabilities.wslDistros.includes(selectedWslDistroName)
      ? [selectedWslDistroName, ...capabilities.wslDistros]
      : capabilities.wslDistros
  const showGitBashOption = capabilities.gitBashAvailable || windowsShell === WINDOWS_GIT_BASH_SHELL
  const addableAsHost = useDistrosBecomeWslHosts() && capabilities.wslDistros.length > 0
  // Kept while the step is open, so clicking another shell can be undone.
  const [wslWasDefault, setWslWasDefault] = useState(windowsShell === 'wsl.exe')
  if (windowsShell === 'wsl.exe' && !wslWasDefault) {
    setWslWasDefault(true)
  }
  const showWslOption =
    windowsShell === 'wsl.exe' || (capabilities.wslAvailable && (!addableAsHost || wslWasDefault))

  const setSelectPortalHost = useCallback((node: HTMLDivElement | null) => {
    // Portal inside onboarding so its overlay cannot block the distro menu.
    setSelectPortalRoot(node?.closest<HTMLElement>('[data-onboarding-overlay]') ?? node)
  }, [])

  const shellOptions: ShellOption[] = [
    {
      value: 'powershell.exe',
      label: t('auto.components.onboarding.WindowsTerminalStep.powerShell', 'PowerShell'),
      description: capabilities.pwshAvailable
        ? t(
            'auto.components.onboarding.WindowsTerminalStep.powerShellPwsh',
            'Uses PowerShell 7+ when available, with Windows PowerShell as fallback.'
          )
        : t(
            'auto.components.onboarding.WindowsTerminalStep.powerShellInbox',
            'Uses the Windows PowerShell available on every supported Windows install.'
          )
    },
    {
      value: 'cmd.exe',
      label: t('auto.components.onboarding.WindowsTerminalStep.commandPrompt', 'Command Prompt'),
      description: t(
        'auto.components.onboarding.WindowsTerminalStep.commandPromptDescription',
        'Opens new terminal panes with classic cmd.exe behavior.'
      )
    },
    ...(showGitBashOption
      ? [
          {
            value: WINDOWS_GIT_BASH_SHELL,
            label: t('auto.components.onboarding.WindowsTerminalStep.gitBash', 'Git Bash'),
            description: capabilities.gitBashAvailable
              ? t(
                  'auto.components.onboarding.WindowsTerminalStep.gitBashDescription',
                  'Uses Git for Windows bash.exe for Unix-style shell workflows.'
                )
              : t(
                  'auto.components.onboarding.WindowsTerminalStep.gitBashUnavailable',
                  'Selected, but Git Bash was not detected on this machine.'
                ),
            disabled: !capabilities.gitBashAvailable
          } satisfies ShellOption
        ]
      : []),
    ...(showWslOption
      ? [
          {
            value: 'wsl.exe',
            label: t('auto.components.onboarding.WindowsTerminalStep.wsl', 'WSL'),
            description: capabilities.wslAvailable
              ? t(
                  'auto.components.onboarding.WindowsTerminalStep.wslDescription',
                  'Starts new terminal panes inside your Windows Subsystem for Linux default.'
                )
              : t(
                  'auto.components.onboarding.WindowsTerminalStep.wslUnavailable',
                  'Selected, but WSL was not detected on this machine.'
                ),
            disabled: !capabilities.wslAvailable
          } satisfies ShellOption
        ]
      : [])
  ]

  const rightClickOptions: RightClickOption[] = [
    {
      value: 'paste',
      label: t(
        'auto.components.onboarding.WindowsTerminalStep.rightClickPaste',
        'Paste on right-click'
      ),
      description: t(
        'auto.components.onboarding.WindowsTerminalStep.rightClickPasteDescription',
        'Right-click pastes the clipboard. Ctrl+right-click opens the context menu.'
      )
    },
    {
      value: 'menu',
      label: t(
        'auto.components.onboarding.WindowsTerminalStep.rightClickMenu',
        'Open context menu'
      ),
      description: t(
        'auto.components.onboarding.WindowsTerminalStep.rightClickMenuDescription',
        'Right-click opens the terminal menu. Paste from the menu or keyboard.'
      )
    }
  ]

  if (!settings) {
    return (
      <div className="rounded-xl border border-border bg-muted/20 px-5 py-4 text-sm text-muted-foreground">
        {t(
          'auto.components.onboarding.WindowsTerminalStep.loading',
          'Loading terminal settings...'
        )}
      </div>
    )
  }

  const rightClickValue = settings.terminalRightClickToPaste ? 'paste' : 'menu'
  const rightClickDescription =
    rightClickOptions.find((option) => option.value === rightClickValue)?.description ??
    rightClickOptions[0].description

  return (
    <div ref={setSelectPortalHost} data-windows-terminal-step>
      {/* First, so it is in view without scrolling at any window size. */}
      <Collapse open={addableAsHost}>
        <div className="pb-6">
          <OnboardingWslHostRow
            distros={capabilities.wslDistros}
            dialogContainer={selectPortalRoot}
          />
        </div>
      </Collapse>
      <section>
        <div className="space-y-3">
          <div className="space-y-1">
            <h2 className="text-sm font-semibold text-foreground">
              {t('auto.components.onboarding.WindowsTerminalStep.defaultShell', 'Default Shell')}
            </h2>
            <p className="text-[13px] leading-relaxed text-muted-foreground">
              {t(
                'auto.components.onboarding.WindowsTerminalStep.defaultShellDescription',
                'Choose the shell Orca opens for new Windows terminal panes.'
              )}
            </p>
          </div>

          <div className="grid gap-3 md:grid-cols-2">
            {shellOptions.map((option) => (
              <PreferenceCard
                key={option.value}
                icon={<ShellIcon shell={option.value} size={18} />}
                label={option.label}
                description={option.description}
                selected={windowsShell === option.value}
                disabled={option.disabled}
                onClick={() => void updateSettings({ terminalWindowsShell: option.value })}
              />
            ))}
          </div>
        </div>

        <Collapse open={windowsShell === 'wsl.exe'}>
          <div className="pt-3">
            <div className="rounded-xl border border-border bg-muted/20 px-4 py-3">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0 space-y-1">
                  <div className="text-sm font-medium text-foreground">
                    {t(
                      'auto.components.onboarding.WindowsTerminalStep.wslDistribution',
                      'WSL Distribution'
                    )}
                  </div>
                  <p className="text-[13px] leading-relaxed text-muted-foreground">
                    {t(
                      'auto.components.onboarding.WindowsTerminalStep.wslDistributionDescription',
                      'Use the Windows default distribution or choose a specific installed distro.'
                    )}
                  </p>
                </div>
                <Select
                  value={selectedWslDistro}
                  disabled={capabilities.isLoading || !capabilities.wslAvailable}
                  onValueChange={(value) =>
                    void updateSettings({
                      terminalWindowsWslDistro: value === DEFAULT_WSL_DISTRO_VALUE ? null : value
                    })
                  }
                >
                  <SelectTrigger
                    size="sm"
                    aria-label={t(
                      'auto.components.onboarding.WindowsTerminalStep.wslDistribution',
                      'WSL Distribution'
                    )}
                    className="w-full sm:w-52"
                  >
                    <SelectValue
                      placeholder={
                        capabilities.isLoading
                          ? t(
                              'auto.components.onboarding.WindowsTerminalStep.loadingDistros',
                              'Loading distributions'
                            )
                          : t(
                              'auto.components.onboarding.WindowsTerminalStep.windowsDefault',
                              'Windows default'
                            )
                      }
                    />
                  </SelectTrigger>
                  <SelectContent
                    portalContainer={selectPortalRoot}
                    align="end"
                    className="z-[120] w-[--radix-select-trigger-width]"
                  >
                    <SelectItem value={DEFAULT_WSL_DISTRO_VALUE}>
                      {t(
                        'auto.components.onboarding.WindowsTerminalStep.windowsDefault',
                        'Windows default'
                      )}
                    </SelectItem>
                    {wslDistroOptions.map((distro) => (
                      <SelectItem key={distro} value={distro}>
                        {distro}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
          </div>
        </Collapse>
      </section>

      <section className="mt-6 space-y-3">
        <div className="space-y-1">
          <h2 className="text-sm font-semibold text-foreground">
            {t(
              'auto.components.onboarding.WindowsTerminalStep.rightClickBehavior',
              'Right-click behavior'
            )}
          </h2>
          <p className="text-[13px] leading-relaxed text-muted-foreground">
            {t(
              'auto.components.onboarding.WindowsTerminalStep.rightClickBehaviorDescription',
              'Pick the terminal mouse behavior that matches your Windows muscle memory.'
            )}
          </p>
        </div>

        <div className="max-w-xl space-y-2">
          <SettingsSegmentedControl
            value={rightClickValue}
            onChange={(value) =>
              void updateSettings({ terminalRightClickToPaste: value === 'paste' })
            }
            options={rightClickOptions}
            ariaLabel={t(
              'auto.components.onboarding.WindowsTerminalStep.rightClickBehavior',
              'Right-click behavior'
            )}
            equalWidth
          />
          <p className="text-[12px] leading-relaxed text-muted-foreground">
            {rightClickDescription}
          </p>
        </div>
      </section>
    </div>
  )
}

function PreferenceCard({
  icon,
  label,
  description,
  selected,
  disabled,
  onClick
}: {
  icon: React.JSX.Element
  label: string
  description: string
  selected: boolean
  disabled?: boolean
  onClick: () => void
}): React.JSX.Element {
  return (
    <button
      type="button"
      aria-pressed={selected}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        'group relative min-h-28 rounded-xl border p-4 text-left outline-none transition-all focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-60',
        selected
          ? 'border-foreground/55 bg-foreground/[0.06] ring-2 ring-ring/35'
          : 'border-border bg-muted/25 hover:bg-muted/45'
      )}
    >
      {selected ? (
        <span className="absolute right-3 top-3 grid size-5 place-items-center rounded-full bg-primary text-primary-foreground shadow-sm">
          <Check className="size-3" strokeWidth={3} />
        </span>
      ) : null}
      <span className="flex min-w-0 items-start gap-3 pr-7">
        <span className="grid size-9 shrink-0 place-items-center rounded-lg border border-border bg-background text-foreground">
          {icon}
        </span>
        <span className="min-w-0 space-y-1">
          <span className="block text-sm font-medium text-foreground">{label}</span>
          <span className="block text-[12px] leading-relaxed text-muted-foreground">
            {description}
          </span>
        </span>
      </span>
    </button>
  )
}
