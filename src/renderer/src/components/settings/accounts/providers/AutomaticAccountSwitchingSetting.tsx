import { useEffect, useState, useTransition } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { DialogCancel } from '@/components/ui/dialog-parts'
import { Label } from '@/components/ui/label'
import { useTranslate } from '@/i18n/use-translate'
import { onAutomaticAccountSwitchChanged } from '@/runtime/rpc/subscriptions/runtime-client-events'
import { toRuntimeExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import {
  automaticAccountSwitchAcceptedAt,
  readHostOwnedSetting
} from '../../../../../../shared/settings/host-owned-settings'
import { useServerSettingValue, type HostSettingsReply } from '../../host-scope/use-host-setting'
import { SettingsSwitchRow } from '../../form-controls/SettingsFormControls'
import type { AccountsPaneSectionModel } from '../accounts-pane-types'

const readSetting = (settings: HostSettingsReply) =>
  readHostOwnedSetting(settings, 'automaticAccountSwitching')
export function AutomaticAccountSwitchingSetting({
  label,
  model: { accountOwner, settings, updateSettingsOrThrow }
}: {
  label: string
  model: Pick<AccountsPaneSectionModel, 'accountOwner' | 'settings' | 'updateSettingsOrThrow'>
}): React.JSX.Element | null {
  const t = useTranslate()
  const [accepted, setAccepted] = useState<boolean | null>(null)
  const [saving, startTransition] = useTransition()
  const environmentId = accountOwner.kind === 'environment' ? accountOwner.environmentId : null
  const updateFailedMessage = t(
    'accounts.automaticSwitch.saveFailed',
    'Could not save automatic account switching'
  )
  const { setting, retry, update } = useServerSettingValue({
    environmentId,
    read: readSetting,
    updateFailedMessage
  })
  useEffect(
    () =>
      environmentId
        ? onAutomaticAccountSwitchChanged(retry, toRuntimeExecutionHostId(environmentId))
        : undefined,
    [environmentId, retry]
  )
  if (environmentId && setting.state !== 'ready') {
    return null
  }
  const value = setting.state === 'ready' ? setting.value : settings.automaticAccountSwitching
  const enabled = automaticAccountSwitchAcceptedAt(value) !== undefined
  const save = (on: boolean) => {
    const patch = { automaticAccountSwitching: on ? { acceptedAt: Date.now() } : null }
    startTransition(async () => {
      try {
        await (environmentId ? update(patch) : updateSettingsOrThrow(patch))
      } catch {
        toast.error(updateFailedMessage)
      }
    })
  }
  return (
    <>
      <SettingsSwitchRow
        label={label}
        checked={enabled}
        disabled={saving}
        onChange={() => (enabled ? save(false) : setAccepted(false))}
      />
      <Dialog open={accepted !== null} onOpenChange={(open) => setAccepted(open ? false : null)}>
        <DialogContent size="confirm" surface="security" initialFocus="cancel">
          <DialogHeader>
            <DialogTitle>
              {t('accounts.automaticSwitch.dialogTitle', 'Switch accounts automatically?')}
            </DialogTitle>
            <DialogDescription>
              {t(
                'accounts.automaticSwitch.risk',
                'When a supported agent runs out of included usage, Orca can switch to the next eligible saved account for that agent on this host. Providers may restrict or suspend your accounts if they treat automatic switching as bypassing usage limits. Automatic switching depends on verified usage for both accounts.'
              )}
            </DialogDescription>
          </DialogHeader>
          <Label variant="dialog">
            <Checkbox
              checked={accepted === true}
              onCheckedChange={(checked) => setAccepted(checked === true)}
            />
            {t('accounts.automaticSwitch.acceptRisk', 'I understand and accept this risk')}
          </Label>
          <DialogFooter>
            <DialogCancel>{t('antigravity.usage.disclaimer.cancel', 'Cancel')}</DialogCancel>
            <Button
              size="sm"
              disabled={!accepted || saving}
              onClick={() => {
                setAccepted(null)
                save(true)
              }}
            >
              {t('antigravity.usage.disclaimer.confirm', 'Turn on')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
