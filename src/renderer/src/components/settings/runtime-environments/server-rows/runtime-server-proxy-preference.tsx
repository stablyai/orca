import { useId, useState } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { Checkbox } from '../../../ui/checkbox'
import { Label } from '../../../ui/label'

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
            void window.api.settings
              .setPairedRuntimeDirect({ environmentId, direct: checked === true })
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
        <Label htmlFor={id}>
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
