import { useId, useState, useTransition } from 'react'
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
import { Switch } from '@/components/ui/switch'
import { useTranslate } from '@/i18n/use-translate'
import type { OrderedAccountProvider } from '../../../../../../shared/agent-accounts/provider-account-order'
import { automaticAccountSwitchAcceptedAt } from '../../../../../../shared/settings/automatic-account-switching'
import { readHostOwnedSetting } from '../../../../../../shared/settings/host-owned-settings'
import { useServerSettingValue, type HostSettingsReply } from '../../host-scope/use-host-setting'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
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
  const id = useId()
  const acceptanceId = useId()
  const [open, setOpen] = useState(false)
  const [accepted, setAccepted] = useState(false)
  const [saving, startTransition] = useTransition()
  const environmentId =
    model.accountOwner.kind === 'environment' ? model.accountOwner.environmentId : null
  const updateFailedMessage = t(
    'accounts.automaticSwitch.saveFailed',
    'Could not save automatic account switching'
  )
  const remote = useServerSettingValue({ environmentId, read: readSetting, updateFailedMessage })
  if (environmentId && remote.setting.state !== 'ready') {
    return null
  }
  const value = environmentId
    ? remote.setting.state === 'ready' && remote.setting.value
    : model.settings.automaticAccountSwitching
  const enabled = automaticAccountSwitchAcceptedAt(value || undefined, provider) !== undefined
  const title = t('accounts.automaticSwitch.title', 'Switch accounts automatically')
  const providerName = provider === 'claude' ? 'Claude' : 'Codex'
  const setDialogOpen = (next: boolean) => {
    setAccepted(false)
    setOpen(next)
  }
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
      <SearchableSetting
        title={title}
        keywords={[providerName, 'rate limit']}
        className="flex items-center justify-between gap-4 py-3"
      >
        <Label htmlFor={id}>{title}</Label>
        <Switch
          id={id}
          checked={enabled}
          disabled={saving}
          onCheckedChange={(checked) => (checked ? setDialogOpen(true) : save(false))}
        />
      </SearchableSetting>
      <Dialog open={open} onOpenChange={setDialogOpen}>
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
                'accounts.automaticSwitch.dialogScope',
                'When the active account reaches its usage limit, Orca can select the next eligible account in your order on this host.'
              )}{' '}
              {provider === 'claude'
                ? t(
                    'accounts.automaticSwitch.claudeRisk',
                    'Anthropic may restrict or suspend your Claude accounts if it treats automatic switching as bypassing usage limits.'
                  )
                : t(
                    'accounts.automaticSwitch.codexRisk',
                    'OpenAI’s terms prohibit circumventing rate limits. OpenAI may restrict or suspend your Codex accounts if it treats automatic switching this way.'
                  )}
            </DialogDescription>
          </DialogHeader>
          <div className="flex items-center gap-2">
            <Checkbox
              id={acceptanceId}
              checked={accepted}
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
                setDialogOpen(false)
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
