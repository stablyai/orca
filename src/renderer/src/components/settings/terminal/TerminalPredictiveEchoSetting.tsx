import React, { useId, useMemo, useRef, useState } from 'react'
import { Label } from '../../ui/label'
import { RotateCcw } from 'lucide-react'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  isOwnedSshTargetId,
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { getManagedOrcadSshTargetId } from '../../../../../shared/execution-host/managed-orcad-execution-host'
import {
  clearHostSettingOverride,
  enqueueHostSettingOverridesWrite,
  getHostDisplayLabelOverrides,
  getHostSettingOverride,
  setHostSettingOverride
} from '../../../../../shared/execution-host/host-setting-overrides'
import { isWslHostRuntimeEnvironment } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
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
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'

type TerminalPredictiveEchoSettingProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}

type RemoteHostChoice = {
  id: HostSettingScope
  label: string
  aliasHostIds: readonly ExecutionHostId[]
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
  const choices = useMemo<RemoteHostChoice[]>(() => {
    const labelOverrides = getHostDisplayLabelOverrides({ hostSettingOverrides: hostOverrides })
    const next: RemoteHostChoice[] = [
      { id: CLIENT_DEFAULT_SCOPE, label: defaultScopeLabel, aliasHostIds: [] }
    ]
    const managedBySshTarget = new Map<string, { id: string; name: string }>()
    for (const env of runtimeEnvironments) {
      if (isWslHostRuntimeEnvironment(env)) {
        continue
      }
      const managedSshTargetId = getManagedOrcadSshTargetId(env)
      if (managedSshTargetId) {
        managedBySshTarget.set(managedSshTargetId, { id: env.id, name: env.name })
      }
    }
    const emittedRuntimeIds = new Set<string>()
    for (const [targetId, fallbackLabel] of sshTargetLabels) {
      if (isOwnedSshTargetId(targetId)) {
        continue
      }
      const sshHostId = toSshExecutionHostId(targetId)
      const managed = managedBySshTarget.get(targetId)
      if (managed) {
        emittedRuntimeIds.add(managed.id)
        const runtimeHostId = toRuntimeExecutionHostId(managed.id)
        next.push({
          id: runtimeHostId,
          aliasHostIds: [sshHostId],
          label:
            labelOverrides.get(runtimeHostId) ??
            labelOverrides.get(sshHostId) ??
            (fallbackLabel || managed.name || targetId)
        })
      } else {
        next.push({
          id: sshHostId,
          aliasHostIds: [],
          label: labelOverrides.get(sshHostId) ?? (fallbackLabel || targetId)
        })
      }
    }
    for (const env of runtimeEnvironments) {
      if (isWslHostRuntimeEnvironment(env) || emittedRuntimeIds.has(env.id)) {
        continue
      }
      const runtimeHostId = toRuntimeExecutionHostId(env.id)
      const managedSshTargetId = getManagedOrcadSshTargetId(env)
      const aliasSshHostId = managedSshTargetId ? toSshExecutionHostId(managedSshTargetId) : null
      next.push({
        id: runtimeHostId,
        aliasHostIds: aliasSshHostId ? [aliasSshHostId] : [],
        label:
          labelOverrides.get(runtimeHostId) ??
          (aliasSshHostId ? labelOverrides.get(aliasSshHostId) : undefined) ??
          (env.name || env.id)
      })
    }
    return next
  }, [defaultScopeLabel, hostOverrides, runtimeEnvironments, sshTargetLabels])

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
    const saveHostSettings =
      updateSettings === storeUpdateSettings ? storeUpdateSettingsOrThrow : updateSettings
    void enqueueHostSettingOverridesWrite(async () => {
      let nextOverrides = (useAppStore.getState().settings ?? settings).hostSettingOverrides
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
      await Promise.resolve(saveHostSettings({ hostSettingOverrides: nextOverrides }))
    })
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
            { key: 'components.settings.terminal.search.predictive', fallback: 'predictive' },
            { key: 'components.settings.terminal.search.localEcho', fallback: 'local echo' },
            { key: 'components.settings.terminal.search.remote', fallback: 'remote' },
            { key: 'components.settings.terminal.search.ssh', fallback: 'ssh' },
            { key: 'components.settings.terminal.search.latency', fallback: 'latency' },
            { key: 'components.settings.terminal.search.lag', fallback: 'lag' },
            { key: 'components.settings.terminal.search.typing', fallback: 'typing' },
            { key: 'auto.components.settings.terminal.search.39ea7c0d28', fallback: 'terminal' }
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

      <SearchableSetting
        title={t('components.settings.TerminalPredictiveEcho.styleTitle', 'Predicted text style')}
        description={t(
          'components.settings.TerminalPredictiveEcho.styleDescription',
          'Style typed text until the remote host confirms it.'
        )}
        keywords={searchKeywords(
          [
            { key: 'components.settings.terminal.search.predictive', fallback: 'predictive' },
            { key: 'components.settings.terminal.search.echo', fallback: 'echo' },
            { key: 'components.settings.terminal.search.underline', fallback: 'underline' },
            { key: 'components.settings.terminal.search.dim', fallback: 'dim' },
            { key: 'components.settings.terminal.search.style', fallback: 'style' },
            { key: 'components.settings.terminal.search.remote', fallback: 'remote' },
            { key: 'auto.components.settings.terminal.search.39ea7c0d28', fallback: 'terminal' }
          ],
          t
        )}
      >
        <SettingsRow
          label={t('components.settings.TerminalPredictiveEcho.styleTitle', 'Predicted text style')}
          description={t(
            'components.settings.TerminalPredictiveEcho.styleDescription',
            'Style typed text until the remote host confirms it.'
          )}
          control={
            <SettingsSegmentedControl
              ariaLabel={t(
                'components.settings.TerminalPredictiveEcho.styleTitle',
                'Predicted text style'
              )}
              value={style}
              onChange={(nextStyle) =>
                updateSettings({ terminalRemotePredictiveEchoStyle: nextStyle })
              }
              options={[
                {
                  value: 'underline',
                  label: t('components.settings.TerminalPredictiveEcho.styleUnderline', 'Underline')
                },
                {
                  value: 'dim',
                  label: t('components.settings.TerminalPredictiveEcho.styleDim', 'Dim')
                },
                {
                  value: 'none',
                  label: t('components.settings.TerminalPredictiveEcho.styleNone', 'None')
                }
              ]}
            />
          }
        />
      </SearchableSetting>
    </>
  )
}
