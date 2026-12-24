import { useId, useState } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { Checkbox } from '../../../ui/checkbox'
import { Label } from '../../../ui/label'

let pendingWrite: Promise<void> = Promise.resolve()

function setDirectRoute(environmentId: string, direct: boolean): Promise<void> {
  const write = pendingWrite.then(async () => {
    const ids = new Set(useAppStore.getState().settings?.pairedRuntimeDirectServerIds ?? [])
    if (direct) {
      ids.add(environmentId)
    } else {
      ids.delete(environmentId)
    }
    await appStoreActions.updateSettingsOrThrow({ pairedRuntimeDirectServerIds: [...ids] })
  })
  pendingWrite = write.catch(() => {})
  return write
}

export function RuntimeServerProxyPreference({
  environmentId
}: {
  environmentId: string
}): React.JSX.Element {
  const t = useTranslate()
  const id = useId()
  const direct = useAppStoreKey(
    'settings',
    (settings) => settings?.pairedRuntimeDirectServerIds?.includes(environmentId) ?? false
  )
  const [saving, setSaving] = useState(false)
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-2">
        <Checkbox
          id={id}
          checked={direct}
          disabled={saving}
          onCheckedChange={(checked) => {
            setSaving(true)
            void setDirectRoute(environmentId, checked === true)
              .catch(() => {
                toast.error(
                  t(
                    'auto.components.settings.serverList.proxySaveFailed',
                    'Couldn’t save the proxy preference.'
                  )
                )
              })
              .finally(() => setSaving(false))
          }}
        />
        <Label htmlFor={id} className="text-xs">
          {t(
            'auto.components.settings.serverList.proxyDirect',
            'Connect directly (ignore desktop proxy)'
          )}
        </Label>
      </div>
      <p className="text-muted-foreground">
        {t(
          'auto.components.settings.serverList.proxyDirectHint',
          'Unchecked uses this computer’s proxy settings. Disconnect and reconnect this server to apply a change.'
        )}
      </p>
    </div>
  )
}
