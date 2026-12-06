import { Pause, Play } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { AutomaticAccountSwitchProvider } from '../../../../../shared/settings/host-owned-settings'
import { AccountRowActionButton } from './provider-account-list'

export type AccountsPanePaused = {
  isPaused: (provider: AutomaticAccountSwitchProvider, id: string) => boolean
  toggle: (provider: AutomaticAccountSwitchProvider, id: string) => void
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
      label={
        paused
          ? t('accounts.pause.resume', 'Resume auto switching for this account')
          : t('accounts.pause.pause', 'Pause auto switching for this account')
      }
      pressed={paused}
      disabled={disabled}
      onClick={(event) => {
        event.stopPropagation()
        onToggle()
      }}
    />
  )
}
