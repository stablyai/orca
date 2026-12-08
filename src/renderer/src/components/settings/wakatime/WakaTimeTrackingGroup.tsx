import { useEffect, useRef, useState } from 'react'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  WakaTimeBrowserTrackMode,
  WakaTimeRelayTargetMode,
  WakaTimeSettings
} from '../../../../../shared/wakatime/wakatime-types'
import {
  SettingsRow,
  SettingsSegmentedControl,
  SettingsSwitchRow
} from '../form-controls/SettingsFormControls'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { WakaTimeRelayProjectsRow } from './WakaTimeRelayProjectsRow'

type WakaTimeTrackingGroupProps = {
  target: RuntimeClientTarget
  waka: WakaTimeSettings
  patchWakaTime: (patch: Partial<WakaTimeSettings>) => Promise<boolean>
}

export function WakaTimeTrackingGroup({
  target,
  waka,
  patchWakaTime
}: WakaTimeTrackingGroupProps): React.JSX.Element {
  const t = useTranslate()
  const [minDraft, setMinDraft] = useState(String(waka.relayIntervalSeconds))
  const [maxDraft, setMaxDraft] = useState(String(waka.relayIntervalMaxSeconds))
  const draftRef = useRef({ minGen: 0, maxGen: 0, minDirty: false, maxDirty: false })
  const commitSeqRef = useRef(0)
  const pendingRef = useRef<{ min: number; max: number } | null>(null)
  const confirmedRef = useRef({ min: waka.relayIntervalSeconds, max: waka.relayIntervalMaxSeconds })
  confirmedRef.current = { min: waka.relayIntervalSeconds, max: waka.relayIntervalMaxSeconds }

  useEffect(() => {
    if (!draftRef.current.minDirty) {
      setMinDraft(String(waka.relayIntervalSeconds))
    }
  }, [waka.relayIntervalSeconds])

  useEffect(() => {
    if (!draftRef.current.maxDirty) {
      setMaxDraft(String(waka.relayIntervalMaxSeconds))
    }
  }, [waka.relayIntervalMaxSeconds])

  const commitInterval = async (editedField: 'min' | 'max'): Promise<void> => {
    const minGenAtCommit = draftRef.current.minGen
    const maxGenAtCommit = draftRef.current.maxGen
    const effectiveMin = pendingRef.current?.min ?? waka.relayIntervalSeconds
    const effectiveMax = pendingRef.current?.max ?? waka.relayIntervalMaxSeconds
    const parsedMin = Number.parseInt(minDraft.trim(), 10)
    const parsedMax = Number.parseInt(maxDraft.trim(), 10)
    const rawMin = Number.isFinite(parsedMin)
      ? Math.max(30, Math.min(1800, parsedMin))
      : effectiveMin
    const rawMax = Number.isFinite(parsedMax)
      ? Math.max(30, Math.min(1800, parsedMax))
      : effectiveMax
    const nextMin = editedField === 'max' ? Math.min(rawMin, rawMax) : rawMin
    const nextMax = editedField === 'min' ? Math.max(rawMin, rawMax) : rawMax
    setMinDraft(String(nextMin))
    setMaxDraft(String(nextMax))
    if (nextMin === effectiveMin && nextMax === effectiveMax) {
      if (pendingRef.current === null) {
        draftRef.current.minDirty = false
        draftRef.current.maxDirty = false
      }
      return
    }
    draftRef.current.minDirty = true
    draftRef.current.maxDirty = true
    const seq = ++commitSeqRef.current
    pendingRef.current = { min: nextMin, max: nextMax }
    const saved = await patchWakaTime({
      relayIntervalSeconds: nextMin,
      relayIntervalMaxSeconds: nextMax
    })
    if (seq !== commitSeqRef.current) {
      return
    }
    pendingRef.current = null
    if (draftRef.current.minGen === minGenAtCommit) {
      draftRef.current.minDirty = false
      if (!saved) {
        setMinDraft(String(confirmedRef.current.min))
      }
    }
    if (draftRef.current.maxGen === maxGenAtCommit) {
      draftRef.current.maxDirty = false
      if (!saved) {
        setMaxDraft(String(confirmedRef.current.max))
      }
    }
  }

  return (
    <SettingsGroup
      title={t('wakatime.settings.trackingGroup', 'Tracked Activities')}
      description={t(
        'wakatime.settings.trackingGroupDescription',
        'Choose which Orca surfaces emit heartbeats.'
      )}
    >
      <SettingsSwitchRow
        label={t('wakatime.settings.trackEditor', 'Code editor')}
        description={t(
          'wakatime.settings.trackEditorDesc',
          'File edits, saves, cursor movement, and code reading (researching).'
        )}
        checked={waka.trackEditor}
        onChange={() => patchWakaTime({ trackEditor: !waka.trackEditor })}
      />
      <SettingsSwitchRow
        label={t('wakatime.settings.trackTerminal', 'Terminals')}
        description={t(
          'wakatime.settings.trackTerminalDesc',
          'Active terminal tabs and interactive shell work.'
        )}
        checked={waka.trackTerminal}
        onChange={() => patchWakaTime({ trackTerminal: !waka.trackTerminal })}
      />
      <SettingsSwitchRow
        label={t('wakatime.settings.trackAgents', 'AI agent sessions & chat')}
        description={t(
          'wakatime.settings.trackAgentsContinuousDesc',
          'Continuously send heartbeats while AI agents are working (including in the background) and during agent chat.'
        )}
        checked={waka.trackAgents}
        onChange={() => patchWakaTime({ trackAgents: !waka.trackAgents })}
      />
      <SettingsSwitchRow
        label={t('wakatime.settings.syncAiHeartbeats', 'Sync AI heartbeats via CLI')}
        description={t(
          'wakatime.settings.syncAiHeartbeatsDesc',
          'Invoke wakatime-cli --sync-ai-heartbeats after AI agent activity.'
        )}
        checked={waka.syncAiHeartbeats}
        onChange={() => patchWakaTime({ syncAiHeartbeats: !waka.syncAiHeartbeats })}
      />
      <SettingsSwitchRow
        label={t('wakatime.settings.trackGitReview', 'Git diffs & PR review')}
        description={t(
          'wakatime.settings.trackGitReviewDesc',
          'Categorize diff views, conflict reviews, and check details as code reviewing or debugging.'
        )}
        checked={waka.trackGitReview}
        onChange={() => patchWakaTime({ trackGitReview: !waka.trackGitReview })}
      />
      <SettingsSwitchRow
        label={t('wakatime.settings.trackBrowser', 'Embedded browser')}
        description={t(
          'wakatime.settings.trackBrowserDesc',
          'Track browsing time inside Orca browser tabs.'
        )}
        checked={waka.trackBrowser}
        onChange={() => patchWakaTime({ trackBrowser: !waka.trackBrowser })}
      />
      {waka.trackBrowser ? (
        <SettingsRow
          label={t('wakatime.settings.browserMode', 'Browser entity detail')}
          description={t(
            'wakatime.settings.browserModeDesc',
            'Domain only keeps URL paths private.'
          )}
          control={
            <SettingsSegmentedControl<WakaTimeBrowserTrackMode>
              value={waka.browserTrackMode}
              onChange={(browserTrackMode) => patchWakaTime({ browserTrackMode })}
              options={[
                { value: 'domain', label: t('wakatime.settings.domainOnly', 'Domain only') },
                { value: 'url', label: t('wakatime.settings.fullUrl', 'Full URL') }
              ]}
            />
          }
        />
      ) : null}
      <SettingsSwitchRow
        label={t('wakatime.settings.relayModeTitle', 'Relay mode (continuous keepalive)')}
        description={t(
          'wakatime.settings.relayModeDesc',
          'Periodically send heartbeats while Orca is open for open projects or selected projects, regardless of input focus.'
        )}
        checked={waka.relayModeEnabled}
        onChange={() => patchWakaTime({ relayModeEnabled: !waka.relayModeEnabled })}
      />
      {waka.relayModeEnabled ? (
        <>
          <SettingsRow
            label={t('wakatime.settings.relayTargetModeTitle', 'Relay targets')}
            description={t(
              'wakatime.settings.relayTargetModeDesc',
              'Relay every project with an open tab, or pin specific projects to relay whenever Orca is open.'
            )}
            control={
              <SettingsSegmentedControl<WakaTimeRelayTargetMode>
                value={waka.relayTargetMode}
                onChange={(relayTargetMode) => patchWakaTime({ relayTargetMode })}
                options={[
                  {
                    value: 'open',
                    label: t('wakatime.settings.relayTargetOpen', 'Open projects')
                  },
                  {
                    value: 'selected',
                    label: t('wakatime.settings.relayTargetSelected', 'Selected projects')
                  }
                ]}
              />
            }
          />
          {waka.relayTargetMode === 'selected' ? (
            <WakaTimeRelayProjectsRow
              target={target}
              selectedProjects={waka.relayProjects}
              primaryProjects={waka.relayPrimaryProjects}
              onUpdate={patchWakaTime}
            />
          ) : null}
          <SettingsRow
            label={t('wakatime.settings.relayIntervalSecondsTitle', 'Relay interval (seconds)')}
            description={t(
              'wakatime.settings.relayIntervalSecondsDesc',
              'Randomly varies each keepalive interval between min and max seconds so activity looks natural (30 to 1800s).'
            )}
            control={
              <div className="flex items-center gap-1.5">
                <Input
                  type="number"
                  variant="code"
                  min={30}
                  max={1800}
                  step={10}
                  aria-label={t(
                    'wakatime.settings.relayIntervalMinSecondsLabel',
                    'Minimum relay interval (seconds)'
                  )}
                  value={minDraft}
                  onChange={(event) => {
                    draftRef.current.minGen += 1
                    draftRef.current.minDirty = true
                    setMinDraft(event.target.value)
                  }}
                  onBlur={() => void commitInterval('min')}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault()
                      void commitInterval('min')
                    }
                  }}
                  className="h-8 w-20"
                />
                <span className="text-xs text-muted-foreground">–</span>
                <Input
                  type="number"
                  variant="code"
                  min={30}
                  max={1800}
                  step={10}
                  aria-label={t(
                    'wakatime.settings.relayIntervalMaxSecondsLabel',
                    'Maximum relay interval (seconds)'
                  )}
                  value={maxDraft}
                  onChange={(event) => {
                    draftRef.current.maxGen += 1
                    draftRef.current.maxDirty = true
                    setMaxDraft(event.target.value)
                  }}
                  onBlur={() => void commitInterval('max')}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault()
                      void commitInterval('max')
                    }
                  }}
                  className="h-8 w-20"
                />
              </div>
            }
          />
        </>
      ) : null}
    </SettingsGroup>
  )
}
