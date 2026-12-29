import React, { useId, useMemo, useRef, useState } from 'react'
import { Label } from '../../ui/label'
import { RotateCcw } from 'lucide-react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import {
  clearHostSettingOverride,
  getHostSettingOverride,
  setHostSettingOverride
} from '../../../../../shared/execution-host/host-setting-overrides'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type {
  PredictiveEchoMode,
  PredictiveEchoStyle
} from '../../../../../shared/terminal/predictive-echo/contracts'
import {
  normalizePredictiveEchoMode,
  normalizePredictiveEchoStyle,
  resolveEffectivePredictiveEchoMode
} from '../../../../../shared/terminal/predictive-echo/settings'
import { Button } from '../../ui/button'
import { HostCombobox } from '../../host-picker/HostCombobox'
import { SettingsRow, SettingsSegmentedControl } from '../form-controls/SettingsFormControls'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { searchKeywords } from '../search/settings-search-keywords'
import {
  CLIENT_DEFAULT_SCOPE,
  isHostScope,
  type HostSettingScope
} from '../workspaces/directory/host-scoped-setting-scope'
import { PredictedTextStyleSetting } from './PredictedTextStyleSetting'
import { predictiveEchoHostChoices } from './predictive-echo-host-choices'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'

type TerminalPredictiveEchoSettingProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}

export function TerminalPredictiveEchoSetting({
  settings,
  updateSettings
}: TerminalPredictiveEchoSettingProps): React.JSX.Element {
  const t = useTranslate()
  const scopeId = useId()
  const sshTargetLabels = useAppStoreKey('sshTargetLabels')
  const runtimeEnvironments = useAppStoreKey('runtimeEnvironments')
  const storeUpdateSettings = appStoreActions.updateSettings
  const storeUpdateSettingsOrThrow = appStoreActions.updateSettingsOrThrow
  const [scope, setScope] = useState<HostSettingScope>(CLIENT_DEFAULT_SCOPE)

  const defaultScopeLabel = t(
    'components.settings.TerminalPredictiveEcho.allRemoteHosts',
    'All remote hosts'
  )
  const hostOverrides = settings.hostSettingOverrides
  const choices = useMemo(
    () =>
      predictiveEchoHostChoices({
        defaultScopeLabel,
        hostOverrides,
        runtimeEnvironments,
        sshTargetLabels
      }),
    [defaultScopeLabel, hostOverrides, runtimeEnvironments, sshTargetLabels]
  )

  const activeChoice = choices.find((candidate) => candidate.id === scope) ?? choices[0]
  const activeScope = activeChoice.id
  const editingHost = isHostScope(activeScope)
  const showScopePicker = choices.length > 1
  const activeHostIds: readonly ExecutionHostId[] = editingHost
    ? [activeScope, ...activeChoice.aliasHostIds]
    : []

  const hostOverride = editingHost
    ? activeHostIds.reduce<PredictiveEchoMode | undefined>(
        (found, hostId) =>
          found ?? getHostSettingOverride(settings, hostId, 'terminalRemotePredictiveEcho'),
        undefined
      )
    : undefined
  const hasOverride = editingHost && hostOverride !== undefined
  const effectiveMode: PredictiveEchoMode = editingHost
    ? resolveEffectivePredictiveEchoMode(settings, activeScope, activeChoice.aliasHostIds)
    : normalizePredictiveEchoMode(settings.terminalRemotePredictiveEcho)
  const style: PredictiveEchoStyle = normalizePredictiveEchoStyle(
    settings.terminalRemotePredictiveEchoStyle
  )

  const pendingHostEditsRef = useRef<
    Map<ExecutionHostId, { value: PredictiveEchoMode | null; seq: number }>
  >(new Map())
  const editSeqRef = useRef(0)

  const commitHostEdits = (nextMode: PredictiveEchoMode | null): void => {
    const pending = pendingHostEditsRef.current
    const seq = ++editSeqRef.current
    const editedHostIds = [...activeHostIds]
    for (const hostId of editedHostIds) {
      pending.set(hostId, { value: nextMode, seq })
    }
    let nextOverrides = settings.hostSettingOverrides
    for (const [hostId, entry] of pending) {
      nextOverrides =
        entry.value === null
          ? clearHostSettingOverride(
              { hostSettingOverrides: nextOverrides },
              hostId,
              'terminalRemotePredictiveEcho'
            )
          : setHostSettingOverride(
              { hostSettingOverrides: nextOverrides },
              hostId,
              'terminalRemotePredictiveEcho',
              entry.value
            )
    }
    const saveHostSettings =
      updateSettings === storeUpdateSettings ? storeUpdateSettingsOrThrow : updateSettings
    void Promise.resolve(saveHostSettings({ hostSettingOverrides: nextOverrides }))
      .catch((error: unknown) => {
        console.error('[TerminalPredictiveEchoSetting] Failed to update host overrides:', error)
      })
      .finally(() => {
        for (const hostId of editedHostIds) {
          if (pending.get(hostId)?.seq === seq) {
            pending.delete(hostId)
          }
        }
      })
  }

  const handleModeChange = (nextMode: PredictiveEchoMode): void => {
    if (!editingHost) {
      updateSettings({ terminalRemotePredictiveEcho: nextMode })
      return
    }
    commitHostEdits(nextMode)
  }

  const handleResetOverride = (): void => {
    if (!editingHost) {
      return
    }
    commitHostEdits(null)
  }

  const modeDescription =
    effectiveMode === 'off'
      ? t(
          'components.settings.TerminalPredictiveEcho.modeOffDescription',
          'Disabled. Every keystroke waits for the remote host to echo back.'
        )
      : effectiveMode === 'always'
        ? t(
            'components.settings.TerminalPredictiveEcho.modeAlwaysDescription',
            'Predict typing once the prompt confirms echo. Skip passwords and screens with hidden cursors.'
          )
        : t(
            'components.settings.TerminalPredictiveEcho.modeAutoDescription',
            'Predict typing only on slow connections. Passwords and modals stay hidden.'
          )

  return (
    <>
      <SearchableSetting
        title={t(
          'components.settings.TerminalPredictiveEcho.title',
          'Predict typing in remote terminals'
        )}
        description={t(
          'components.settings.TerminalPredictiveEcho.searchDescription',
          'Display text before the remote host confirms each keystroke to reduce typing lag.'
        )}
        keywords={searchKeywords(
          [
            ['components.settings.terminal.search.predictive', 'predictive'],
            ['components.settings.terminal.search.localEcho', 'local echo'],
            ['components.settings.terminal.search.remote', 'remote'],
            ['components.settings.terminal.search.ssh', 'ssh'],
            ['components.settings.terminal.search.latency', 'latency'],
            ['components.settings.terminal.search.lag', 'lag'],
            ['components.settings.terminal.search.typing', 'typing'],
            ['auto.components.settings.terminal.search.39ea7c0d28', 'terminal']
          ],
          t
        )}
      >
        <div data-settings-row="">
          {showScopePicker && (
            <div className="flex flex-wrap items-center justify-end gap-1.5 pt-2">
              <Label htmlFor={scopeId} variant="settings">
                {t('components.settings.TerminalPredictiveEcho.applyTo', 'Apply to')}
              </Label>
              <HostCombobox
                id={scopeId}
                value={activeScope}
                onChange={(next) => {
                  const choice = choices.find((candidate) => candidate.id === next)
                  if (choice) {
                    setScope(choice.id)
                  }
                }}
                options={choices}
                size="xs"
                className="w-44"
              />
              {hasOverride && (
                <Button type="button" variant="ghost-muted" size="xs" onClick={handleResetOverride}>
                  <RotateCcw className="size-3" />
                  {t('components.settings.TerminalPredictiveEcho.reset', 'Reset')}
                </Button>
              )}
            </div>
          )}
          <SettingsRow
            label={t(
              'components.settings.TerminalPredictiveEcho.title',
              'Predict typing in remote terminals'
            )}
            description={modeDescription}
            control={
              <SettingsSegmentedControl
                ariaLabel={t(
                  'components.settings.TerminalPredictiveEcho.title',
                  'Predict typing in remote terminals'
                )}
                value={effectiveMode}
                onChange={handleModeChange}
                options={[
                  {
                    value: 'off',
                    label: t('components.settings.TerminalPredictiveEcho.modeOff', 'Off')
                  },
                  {
                    value: 'auto',
                    label: t('components.settings.TerminalPredictiveEcho.modeAuto', 'Auto')
                  },
                  {
                    value: 'always',
                    label: t('components.settings.TerminalPredictiveEcho.modeAlways', 'Always')
                  }
                ]}
              />
            }
          />
        </div>
      </SearchableSetting>

      <PredictedTextStyleSetting
        style={style}
        onStyleChange={(nextStyle) =>
          updateSettings({ terminalRemotePredictiveEchoStyle: nextStyle })
        }
      />
    </>
  )
}
