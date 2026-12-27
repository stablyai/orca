import type React from 'react'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import {
  EXTERNAL_TERMINAL_CWD_PLACEHOLDER,
  getExternalTerminalPresets,
  normalizeExternalTerminalMode,
  type ExternalTerminalMode
} from '#shared/terminal/external-terminal-settings'
import { isMacUserAgent, isWindowsUserAgent } from '@/app-shell/platform/user-agent-platform'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'
import { SettingsSegmentedControl } from '../form-controls/SettingsFormControls'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { getTerminalExternalAppSearchEntry } from './terminal-external-app-search'

type ExternalTerminalSectionProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}

export function ExternalTerminalSection({
  settings,
  updateSettings
}: ExternalTerminalSectionProps): React.JSX.Element {
  const t = useTranslate()
  const platform: 'darwin' | 'linux' | 'win32' = isMacUserAgent()
    ? 'darwin'
    : isWindowsUserAgent()
      ? 'win32'
      : 'linux'
  const presets = getExternalTerminalPresets(platform)
  const mode = normalizeExternalTerminalMode(settings.externalTerminalMode)
  const command = settings.externalTerminalCommand ?? ''
  const searchEntry = getTerminalExternalAppSearchEntry(t)

  const handleModeChange = (nextMode: ExternalTerminalMode): void => {
    if (nextMode === 'external' && !command.trim()) {
      updateSettings({
        externalTerminalMode: nextMode,
        externalTerminalCommand: presets[0]?.command ?? ''
      })
      return
    }
    updateSettings({ externalTerminalMode: nextMode })
  }

  const handleCommandChange = (nextValue: string): void => {
    updateSettings({ externalTerminalCommand: nextValue })
  }

  const commandEmpty = mode === 'external' && command.trim().length === 0

  return (
    <SettingsGroup title={searchEntry.title} description={searchEntry.description}>
      <SearchableSetting id="terminal-external-app" {...searchEntry}>
        <div className="space-y-3 py-3">
          <SettingsSegmentedControl
            wrap
            ariaLabel={searchEntry.title}
            value={mode}
            onChange={handleModeChange}
            options={[
              {
                value: 'builtin',
                label: t('settings.terminal.externalApp.modeBuiltin', 'Orca (built-in)')
              },
              {
                value: 'external',
                label: t('settings.terminal.externalApp.modeExternal', 'External app')
              }
            ]}
          />
          {mode === 'external' ? (
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center gap-1.5">
                {presets.map((preset) => {
                  const active = command.trim() === preset.command
                  return (
                    <Button
                      key={preset.id}
                      type="button"
                      size="xs"
                      variant={active ? 'secondary' : 'outline'}
                      onClick={() => handleCommandChange(preset.command)}
                    >
                      {preset.label}
                    </Button>
                  )
                })}
              </div>
              <div className="space-y-1.5">
                <label htmlFor="external-terminal-command" className="text-xs font-medium">
                  {t('settings.terminal.externalApp.commandLabel', 'Command template')}
                </label>
                <Input
                  id="external-terminal-command"
                  variant="code"
                  value={command}
                  onChange={(event) => handleCommandChange(event.target.value)}
                  placeholder={presets[0]?.command}
                  spellCheck={false}
                  aria-invalid={commandEmpty}
                  aria-describedby="external-terminal-help"
                />
                <p id="external-terminal-help" className="text-xs text-muted-foreground">
                  {t(
                    'settings.terminal.externalApp.help',
                    'Use {{placeholder}} where the workspace folder should be inserted. External terminals do not get Orca shell integration (wrappers, agent hooks, or injected environment). Agents, automations, CLI launches, and remote workspaces stay built-in.',
                    { placeholder: EXTERNAL_TERMINAL_CWD_PLACEHOLDER }
                  )}
                </p>
                {commandEmpty ? (
                  <p role="alert" className="text-xs text-destructive">
                    {t(
                      'settings.terminal.externalApp.commandRequired',
                      'Enter a command template or switch back to Orca (built-in).'
                    )}
                  </p>
                ) : null}
              </div>
            </div>
          ) : null}
        </div>
      </SearchableSetting>
    </SettingsGroup>
  )
}
