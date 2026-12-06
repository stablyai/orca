import { useEffect, useRef, useState } from 'react'
import { Pause, Play } from 'lucide-react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { onPausedAccountsChanged } from '@/runtime/rpc/subscriptions/runtime-client-events'
import { errorMessage } from '../../../../../shared/errors/error-message'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import {
  hostAcceptsSettingWrite,
  readHostOwnedSetting,
  type AutomaticAccountSwitchProvider
} from '../../../../../shared/settings/host-owned-settings'
import type { PausedAccounts } from '../../../../../shared/settings/paused-accounts'
import { useServerSettingValue, type HostSettingsReply } from '../host-scope/use-host-setting'
import type { AccountsPaneSectionModel } from './accounts-pane-types'
import { AccountRowActionButton } from './provider-account-list'

export type AccountsPanePaused = {
  isPaused: (provider: AutomaticAccountSwitchProvider, id: string) => boolean
  toggle: (provider: AutomaticAccountSwitchProvider, id: string) => void
}

const EMPTY_PAUSED_ACCOUNTS: PausedAccounts = {}

const readPausedAccounts = (settings: HostSettingsReply) =>
  hostAcceptsSettingWrite(settings, 'pausedAccounts')
    ? readHostOwnedSetting(settings, 'pausedAccounts')
    : undefined

export function usePausedAccounts({
  available,
  enabled,
  environmentId,
  settings,
  updateSettingsOrThrow
}: {
  available: boolean
  enabled: boolean
  environmentId: string | null
} & Pick<
  AccountsPaneSectionModel,
  'settings' | 'updateSettingsOrThrow'
>): AccountsPanePaused | null {
  const t = useTranslate()
  const owner = available ? environmentId : null
  const updateFailedMessage = t(
    'accounts.automaticSwitch.saveFailed',
    'Could not save automatic account switching'
  )
  const { setting, retry, update } = useServerSettingValue({
    environmentId: owner,
    read: readPausedAccounts,
    updateFailedMessage
  })
  useEffect(
    () => (owner ? onPausedAccountsChanged(retry, toRuntimeExecutionHostId(owner)) : undefined),
    [owner, retry]
  )
  const [localPending, setLocalPending] = useState<PausedAccounts | null>(null)
  const localGenerationRef = useRef(0)

  if (!available || !enabled || (owner && setting.state !== 'ready')) {
    return null
  }
  const value = owner
    ? setting.state === 'ready'
      ? setting.value
      : EMPTY_PAUSED_ACCOUNTS
    : (localPending ?? settings.pausedAccounts ?? EMPTY_PAUSED_ACCOUNTS)

  return {
    isPaused: (provider, id) => value[provider]?.includes(id) === true,
    toggle: (provider, id) => {
      const current = value[provider] ?? []
      const nextIds = current.includes(id)
        ? current.filter((entry) => entry !== id)
        : [...current, id]
      const nextMap: PausedAccounts = { ...value, [provider]: nextIds }
      const patch = { pausedAccounts: { [provider]: nextIds } }
      if (owner) {
        void update(patch, nextMap)
        return
      }
      const generation = ++localGenerationRef.current
      setLocalPending(nextMap)
      void Promise.resolve(updateSettingsOrThrow(patch))
        .catch((error) => {
          toast.error(updateFailedMessage, { description: errorMessage(error) })
        })
        .finally(() => {
          if (generation === localGenerationRef.current) {
            setLocalPending(null)
          }
        })
    }
  }
}

export function AccountPauseButton({
  paused,
  disabled = false,
  onToggle,
  t = translate
}: {
  paused: boolean
  disabled?: boolean
  onToggle: () => void
  t?: Translate
}): React.JSX.Element {
  return (
    <AccountRowActionButton
      icon={paused ? <Play className="size-3.5" /> : <Pause className="size-3.5" />}
      label={paused ? t('accounts.pause.resume', 'Resume') : t('accounts.pause.pause', 'Pause')}
      pressed={paused}
      disabled={disabled}
      onClick={(event) => {
        event.stopPropagation()
        onToggle()
      }}
    />
  )
}
