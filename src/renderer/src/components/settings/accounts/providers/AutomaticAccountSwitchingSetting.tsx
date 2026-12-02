import { useEffect, useId, useState, useTransition } from 'react'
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
import type { OrderedAccountProvider } from '../../../../../../shared/agent-accounts/provider-account-order'
import { automaticAccountSwitchAcceptedAt } from '../../../../../../shared/settings/automatic-account-switching'
import { readHostOwnedSetting } from '../../../../../../shared/settings/host-owned-settings'
import { useServerSettingValue, type HostSettingsReply } from '../../host-scope/use-host-setting'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { SettingsSwitchRow } from '../../form-controls/SettingsFormControls'
import type { AccountsPaneSectionModel } from '../accounts-pane-types'

const readSetting = (settings: HostSettingsReply) =>
  readHostOwnedSetting(settings, 'automaticAccountSwitching')

export function AutomaticAccountSwitchingSetting({
  provider,
  model
}: {
  provider: OrderedAccountProvider
  model: Pick<AccountsPaneSectionModel, 'accountOwner' | 'settings' | 'updateSettingsOrThrow'>
}): React.JSX.Element | null {
  const t = useTranslate()
  const acceptanceId = useId()
  const [accepted, setAccepted] = useState<boolean | null>(null)
  const [saving, startTransition] = useTransition()
  const environmentId =
    model.accountOwner.kind === 'environment' ? model.accountOwner.environmentId : null
  const updateFailedMessage = t(
    'accounts.automaticSwitch.saveFailed',
    'Could not save automatic account switching'
  )
  const remote = useServerSettingValue({ environmentId, read: readSetting, updateFailedMessage })
  const { retry } = remote
  useEffect(
    () =>
      environmentId
        ? onAutomaticAccountSwitchChanged(retry, toRuntimeExecutionHostId(environmentId))
        : undefined,
    [environmentId, retry]
  )
  const remoteValue = remote.setting.state === 'ready' ? remote.setting.value : undefined
  if (environmentId && !remoteValue) {
    return null
  }
  const value = environmentId ? remoteValue : model.settings.automaticAccountSwitching
  const enabled = automaticAccountSwitchAcceptedAt(value, provider) !== undefined
  const title = t('accounts.automaticSwitch.title', 'Switch accounts automatically')
  const providerName = provider === 'claude' ? 'Claude' : 'Codex'
  const save = (on: boolean) => {
    const patch = {
      automaticAccountSwitching: { [provider]: on ? { acceptedAt: Date.now() } : null }
    }
    startTransition(async () => {
      try {
        await (environmentId ? remote.update(patch) : model.updateSettingsOrThrow(patch))
      } catch {
        toast.error(updateFailedMessage)
      }
    })
  }
  return (
    <>
      <SearchableSetting title={title} keywords={[providerName, 'rate limit']}>
        <SettingsSwitchRow
          label={title}
          checked={enabled}
          disabled={saving}
          onChange={() => (enabled ? save(false) : setAccepted(false))}
        />
      </SearchableSetting>
      <Dialog open={accepted !== null} onOpenChange={(open) => setAccepted(open ? false : null)}>
        <DialogContent size="confirm" surface="security" initialFocus="cancel">
          <DialogHeader>
            <DialogTitle>
              {t(
                'accounts.automaticSwitch.dialogTitle',
                'Switch {{provider}} accounts automatically?',
                { provider: providerName }
              )}
            </DialogTitle>
            <DialogDescription>
              {t(
                'accounts.automaticSwitch.risk',
                'When the active account runs out, Orca can pick the next eligible account in your order on this host. {{company}} may restrict or suspend your accounts if it treats automatic switching as bypassing usage limits.',
                { company: provider === 'claude' ? 'Anthropic' : 'OpenAI' }
              )}
            </DialogDescription>
          </DialogHeader>
          <div className="flex items-center gap-2">
            <Checkbox
              id={acceptanceId}
              checked={accepted === true}
              onCheckedChange={(checked) => setAccepted(checked === true)}
            />
            <Label htmlFor={acceptanceId}>
              {t('accounts.automaticSwitch.acceptRisk', 'I understand and accept this risk')}
            </Label>
          </div>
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
