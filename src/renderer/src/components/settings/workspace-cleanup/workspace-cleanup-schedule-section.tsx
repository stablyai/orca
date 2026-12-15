import { useEffect, useRef, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import {
  runtimeTargetEnvironmentId,
  runtimeTargetForOwnerEnvironment
} from '@/runtime/rpc/targets/runtime-client-target'
import { hasRuntimeRpcErrorCode } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-error-code'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  WorkspaceCleanupSchedule,
  WorkspaceCleanupScheduleStatus
} from '../../../../../shared/workspace-cleanup/workspace-cleanup-schedule'
import { Input } from '../../ui/input'
import { Switch } from '../../ui/switch'
import {
  NumberField,
  SettingsRow,
  SettingsSegmentedControl
} from '../form-controls/SettingsFormControls'
import { SettingsGroup } from '../section-layout/SettingsGroup'

export function WorkspaceCleanupScheduleSection({
  owner,
  onChanged
}: {
  owner: RuntimeClientTarget
  onChanged?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const environmentId = runtimeTargetEnvironmentId(owner)
  const ownerKey = environmentId ?? 'local'
  const currentOwner = useRef(ownerKey)
  currentOwner.current = ownerKey
  const [state, setState] = useState<{
    ownerKey: string
    status: WorkspaceCleanupScheduleStatus
  } | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [unsupported, setUnsupported] = useState(false)
  useEffect(() => {
    let current = true
    setFailure(null)
    setUnsupported(false)
    setBusy(false)
    void callRuntimeRpc<WorkspaceCleanupScheduleStatus>(
      runtimeTargetForOwnerEnvironment(environmentId),
      'workspaceCleanup.schedule',
      {}
    ).then(
      (status) => {
        if (current) {
          setState({ ownerKey, status })
        }
      },
      (error: unknown) => {
        if (!current) {
          return
        }
        if (hasRuntimeRpcErrorCode(error, 'method_not_found')) {
          setUnsupported(true)
        } else {
          setFailure(
            t(
              'components.settings.workspaceCleanup.schedule.readFailed',
              "Couldn't read the cleanup schedule."
            )
          )
        }
      }
    )
    return () => {
      current = false
    }
  }, [environmentId, ownerKey, t])
  const status = state?.ownerKey === ownerKey ? state.status : null
  const save = async (schedule: WorkspaceCleanupSchedule): Promise<void> => {
    if (busy || !status) {
      return
    }
    const writeOwner = ownerKey
    setBusy(true)
    setFailure(null)
    try {
      const saved = await callRuntimeRpc<WorkspaceCleanupScheduleStatus>(
        runtimeTargetForOwnerEnvironment(environmentId),
        'workspaceCleanup.schedule',
        { schedule }
      )
      if (currentOwner.current === writeOwner) {
        setState({ ownerKey: writeOwner, status: saved })
        onChanged?.()
      }
    } catch {
      if (currentOwner.current === writeOwner) {
        setFailure(
          t(
            'components.settings.workspaceCleanup.schedule.saveFailed',
            "Couldn't save the cleanup schedule."
          )
        )
      }
    } finally {
      if (currentOwner.current === writeOwner) {
        setBusy(false)
      }
    }
  }
  return (
    <SettingsGroup
      title={t('components.settings.workspaceCleanup.schedule.title', 'Schedule')}
      description={t(
        'components.settings.workspaceCleanup.schedule.hostTime',
        'Runs on the selected computer, using its local time. Missed daily runs resume once the computer is available.'
      )}
    >
      {failure ? (
        <p role="alert" className="py-3 text-settings-detail text-destructive">
          {failure}
        </p>
      ) : null}
      {unsupported ? (
        <p className="py-3 text-settings-detail text-muted-foreground">
          {t(
            'components.settings.workspaceCleanup.schedule.unsupported',
            'Update this computer to configure its cleanup schedule.'
          )}
        </p>
      ) : null}
      {!status && !unsupported && !failure ? (
        <p role="status" className="py-3 text-settings-detail text-muted-foreground">
          {t('components.settings.workspaceCleanup.schedule.loading', 'Loading schedule…')}
        </p>
      ) : null}
      {status ? (
        <>
          <SettingsRow
            label={t('components.settings.workspaceCleanup.schedule.frequency', 'Run cleanup')}
            control={
              <SettingsSegmentedControl
                value={status.schedule.mode}
                ariaLabel={t(
                  'components.settings.workspaceCleanup.schedule.frequency',
                  'Run cleanup'
                )}
                onChange={(mode) => {
                  if (!busy) {
                    void save({ ...status.schedule, mode })
                  }
                }}
                options={[
                  {
                    value: 'hourly',
                    label: t('components.settings.workspaceCleanup.schedule.hourly', 'Hourly'),
                    disabled: busy
                  },
                  {
                    value: 'daily',
                    label: t('components.settings.workspaceCleanup.schedule.daily', 'Daily'),
                    disabled: busy
                  },
                  {
                    value: 'startup',
                    label: t('components.settings.workspaceCleanup.schedule.startup', 'On startup'),
                    disabled: busy
                  }
                ]}
              />
            }
          />
          {status.schedule.mode === 'daily' ? (
            <SettingsRow
              label={t('components.settings.workspaceCleanup.schedule.time', 'Local time')}
              control={
                <Input
                  key={JSON.stringify([ownerKey, status.schedule.dailyTime, failure])}
                  type="time"
                  className="w-32"
                  defaultValue={status.schedule.dailyTime}
                  disabled={busy}
                  aria-label={t('components.settings.workspaceCleanup.schedule.time', 'Local time')}
                  onBlur={(event) => {
                    if (event.target.validity.valid && event.target.value) {
                      void save({ ...status.schedule, dailyTime: event.target.value })
                    }
                  }}
                />
              }
            />
          ) : null}
          <SettingsRow
            label={t(
              'components.settings.workspaceCleanup.schedule.idle',
              'Only when this computer is idle'
            )}
            description={
              !status.idleSupported
                ? t(
                    'components.settings.workspaceCleanup.schedule.idleUnsupported',
                    'This host cannot observe desktop idle time. Time-based cleanup is still available.'
                  )
                : t(
                    'components.settings.workspaceCleanup.schedule.idleDescription',
                    'Wait for inactivity before scheduled cleanup. Clean up now can still run immediately.'
                  )
            }
            control={
              <Switch
                checked={status.schedule.onlyWhenIdle}
                disabled={busy || (!status.idleSupported && !status.schedule.onlyWhenIdle)}
                aria-label={t(
                  'components.settings.workspaceCleanup.schedule.idle',
                  'Only when this computer is idle'
                )}
                onCheckedChange={(onlyWhenIdle) => {
                  void save({ ...status.schedule, onlyWhenIdle })
                }}
              />
            }
          />
          {status.schedule.onlyWhenIdle && status.idleSupported ? (
            <NumberField
              label={t('components.settings.workspaceCleanup.schedule.idleMinutes', 'Idle for')}
              value={status.schedule.idleMinutes}
              min={1}
              max={240}
              suffix={t('components.settings.workspaceCleanup.schedule.minutes', 'minutes')}
              disabled={busy}
              onChange={(idleMinutes) => {
                void save({ ...status.schedule, idleMinutes })
              }}
            />
          ) : null}
          {status.waitingFor ? (
            <p role="status" className="py-3 text-settings-detail text-muted-foreground">
              {status.waitingFor === 'idle'
                ? t(
                    'components.settings.workspaceCleanup.schedule.waitingIdle',
                    'Waiting for this computer to become idle.'
                  )
                : t(
                    'components.settings.workspaceCleanup.schedule.waitingUnavailable',
                    "Waiting: this host's idle state is unavailable."
                  )}
            </p>
          ) : null}
        </>
      ) : null}
    </SettingsGroup>
  )
}
