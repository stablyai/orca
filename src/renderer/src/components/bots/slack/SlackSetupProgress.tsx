// @protected-copy: drawn inside the security-surface setup dialog
import { Loader2 } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { SlackHandOffConfirm } from './slack-hand-off-parts'

export function SlackSetupProgress({
  checking,
  adding,
  handOff,
  email,
  hostName
}: {
  checking: boolean
  /** The bot Orca is adding by itself. */
  adding?: string
  handOff: boolean
  email: string | null
  hostName: string | null
}): React.JSX.Element {
  const t = useTranslate()
  const status = (
    <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
      <Loader2 className="size-4 animate-spin" />
      {checking
        ? t('bots.slack.setup.checking', 'Checking Slack…')
        : adding
          ? t('bots.slack.orca.adding', 'Adding {{name}} to Slack…', { name: adding })
          : t('bots.slack.setup.settingUp', 'Setting up your Slack app…')}
    </p>
  )
  return handOff && email && hostName ? (
    <div className="space-y-4">
      <SlackHandOffConfirm email={email} host={hostName} />
      {status}
    </div>
  ) : (
    status
  )
}
