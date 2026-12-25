import { errorMessage } from '../../../../../../shared/errors/error-message'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { appStoreActions } from '@/store/actions'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { useTranslate } from '@/i18n/use-translate'
import type { EmulatorHostPreferences } from '../../../../../../shared/emulator/emulator-host-preferences'
import type { AndroidProjectRule } from '../../../../../../shared/emulator/android-project-sharing'
import type { SettingsHostScope } from '../../host-scope/settings-host-scope'
import { SettingsHostScopeUnavailableNotice } from '../../host-scope/SettingsHostScopePicker'
import { Button } from '../../../ui/button'
import { MobileEmulatorSettingsPane } from './MobileEmulatorSettingsPane'
import { RemoteEmulatorSharing } from '../../runtime-environments/catalog/RemoteEmulatorSharing'

type Props = {
  scope: SettingsHostScope
  settings: EmulatorHostPreferences
  page: 'mobile' | 'sharing'
  hostName: string | null
}
type Snapshot = { settings: EmulatorHostPreferences; projects: string[] }
const pending = new Map<string | null, Promise<void>>()

function enqueue(id: string | null, run: () => Promise<void>) {
  const next = (pending.get(id) ?? Promise.resolve()).then(run, run)
  pending.set(id, next)
  return next.finally(() => {
    if (pending.get(id) === next) {
      pending.delete(id)
    }
  })
}

export function HostEmulatorSettings(props: Props) {
  if (!props.scope.available) {
    return <SettingsHostScopeUnavailableNotice />
  }
  const target = props.scope.target
  return (
    <HostEmulatorSettingsContent
      key={target.kind === 'environment' ? target.environmentId : 'local'}
      {...props}
    />
  )
}
function HostEmulatorSettingsContent({
  scope: { target },
  settings: local,
  page,
  hostName
}: Props) {
  const t = useTranslate()
  const [remote, setRemote] = useState<Snapshot | null>(null)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const id = target.kind === 'environment' ? target.environmentId : null
  useEffect(() => {
    if (!id) {
      return undefined
    }
    let active = true
    setError('')
    void enqueue(id, () =>
      callRuntimeRpc<Snapshot>(
        { kind: 'environment', environmentId: id },
        'emulator.hostPreferences',
        {}
      ).then(
        (snapshot) => {
          if (active) {
            setRemote(snapshot)
          }
        },
        (cause) => {
          if (active) {
            setError(String(cause))
          }
        }
      )
    )
    return () => {
      active = false
    }
  }, [id, attempt])
  const settings = id ? remote?.settings : local
  const updateRemote = (
    method: 'emulator.updateHostPreferences' | 'emulator.setDeviceAudience',
    params: unknown
  ) => {
    return enqueue(id, async () => {
      try {
        const saved = await callRuntimeRpc<EmulatorHostPreferences>(target, method, params)
        setRemote((previous) => (previous ? { ...previous, settings: saved } : null))
      } catch (cause) {
        toast.error(errorMessage(cause))
        setAttempt((n) => n + 1)
      }
    })
  }
  if (!settings) {
    return (
      <div role="status">
        {error ? (
          <>
            {error}{' '}
            <Button size="xs" variant="outline" onClick={() => setAttempt((n) => n + 1)}>
              {t('common.retry', 'Retry')}
            </Button>
          </>
        ) : (
          t('emulator.host.loading', 'Loading device settings…')
        )}
      </div>
    )
  }
  const updateSettings = (patch: Partial<EmulatorHostPreferences>) =>
    id
      ? updateRemote('emulator.updateHostPreferences', patch)
      : appStoreActions.updateSettingsOrThrow(patch)
  const audience = (device: string, rule: AndroidProjectRule | null) =>
    updateRemote('emulator.setDeviceAudience', { device, rule })
  if (page === 'mobile') {
    return (
      <MobileEmulatorSettingsPane
        target={target}
        settings={settings}
        updateSettings={updateSettings}
      />
    )
  }
  return (
    <RemoteEmulatorSharing
      settings={settings}
      target={target}
      hostName={hostName}
      projects={remote?.projects}
      updateSettings={updateSettings}
      setAudience={audience}
    />
  )
}
