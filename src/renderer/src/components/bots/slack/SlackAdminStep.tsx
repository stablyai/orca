// @protected-copy: drawn inside the security-surface setup dialog
// An admin has to approve this bot by itself: Orca asks them in Slack, and waits for their answer.
import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DialogFooter } from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import type { SlackAdminStep as SlackAdminStepState } from '../../../../../shared/bots/slack-orca-setup'
import { SlackConnectOnlyButton } from './SlackOrcaStep'
import type { useBotSlackSetup } from './use-bot-slack-setup'

export function SlackAdminStep({
  botName,
  step: { teamId, approval, busy },
  setup,
  onClose
}: {
  botName: string
  step: SlackAdminStepState
  setup: Pick<ReturnType<typeof useBotSlackSetup>, 'askAdmin' | 'connectOnly' | 'setUp'>
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const words = {
    needed: t('bots.slack.orca.ownApproval', 'Slack wants {{name}} approved separately.', {
      name: botName
    }),
    requested: t('bots.slack.admin.waiting', 'Waiting for your Slack admin…'),
    denied: t(
      'bots.slack.admin.denied',
      'Slack didn’t allow this. Only your Slack admin can change that.'
    )
  }
  return (
    <div className="space-y-4">
      <p role="status" className="flex items-center gap-2 text-sm">
        {approval === 'requested' ? <Loader2 className="size-4 animate-spin" /> : null}
        {words[approval]}
      </p>
      {approval === 'needed' ? (
        <DialogFooter className="items-center">
          {/* Slack's own page: an admin allows the bot there at once. */}
          <SlackConnectOnlyButton
            botName={botName}
            label={t('bots.slack.admin.isMe', 'I’m the admin')}
            disabled={busy}
            onClick={() => void setup.connectOnly(teamId)}
          />
          {/* Not focused first: a stray Enter would message the admin. */}
          <Button disabled={busy} onClick={() => void setup.askAdmin(teamId)}>
            {t('bots.slack.admin.ask', 'Ask your admin')}
          </Button>
        </DialogFooter>
      ) : (
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            {t('bots.slack.setup.close', 'Close')}
          </Button>
          {approval === 'denied' ? (
            <Button variant="outline" onClick={() => void setup.setUp(teamId)}>
              {t('bots.slack.setup.retry', 'Try again')}
            </Button>
          ) : null}
        </DialogFooter>
      )}
    </div>
  )
}
