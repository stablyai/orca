// @protected-copy: drawn inside the security-surface setup dialog
// An admin has to approve this bot by itself: Orca asks them in Slack, and waits for their answer.
import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DialogFooter } from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import type { SlackAdminStep as SlackAdminStepState } from '../../../../../shared/bots/slack-orca-setup'

export function SlackAdminStep({
  botName,
  step,
  onAsk,
  onRetry,
  onOwn,
  onClose
}: {
  botName: string
  step: SlackAdminStepState
  onAsk: () => void
  onRetry: () => void
  /** Slack's own page: an admin allows the bot there at once. */
  onOwn: () => void
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  if (step.approval === 'needed') {
    return (
      <div className="space-y-4">
        <p className="text-sm">
          {t('bots.slack.orca.ownApproval', 'Slack wants {{name}} approved separately.', {
            name: botName
          })}
        </p>
        <DialogFooter className="items-center">
          <Button
            variant="link-muted"
            size="inlineText"
            className="mr-auto"
            disabled={step.busy}
            onClick={onOwn}
          >
            {t('bots.slack.admin.isMe', 'I’m the admin')}
          </Button>
          {/* Not focused first: a stray Enter would message the admin. */}
          <Button disabled={step.busy} onClick={onAsk}>
            {t('bots.slack.admin.ask', 'Ask your admin')}
          </Button>
        </DialogFooter>
      </div>
    )
  }
  const denied = step.approval === 'denied'
  return (
    <div className="space-y-4">
      {denied ? (
        <p role="status" className="text-sm">
          {t('bots.slack.admin.denied', 'Your Slack admin said no. Only they can change that.')}
        </p>
      ) : (
        <p role="status" className="flex items-center gap-2 text-sm">
          <Loader2 className="size-4 animate-spin" />
          {t('bots.slack.admin.waiting', 'Waiting for your Slack admin…')}
        </p>
      )}
      <DialogFooter>
        <Button variant="ghost" onClick={onClose}>
          {t('bots.slack.setup.close', 'Close')}
        </Button>
        {denied ? (
          <Button variant="outline" onClick={onRetry}>
            {t('bots.slack.setup.retry', 'Try again')}
          </Button>
        ) : null}
      </DialogFooter>
    </div>
  )
}
