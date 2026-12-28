// @protected-copy: drawn inside the security-surface setup dialog
// Slack asks about Orca once for the whole workspace; Orca then adds this bot and later ones.
import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DialogFooter } from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import type {
  SlackAdminPress,
  SlackAdminStep as SlackAdminStepState,
  SlackOrcaStep as SlackOrcaStepState
} from '../../../../../shared/bots/slack-orca-setup'

export function SlackConnectOnlyButton({
  botName,
  disabled,
  onClick
}: {
  botName: string
  disabled?: boolean
  onClick: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <Button
      variant="link-muted"
      size="inlineText"
      className="mr-auto"
      disabled={disabled}
      onClick={onClick}
    >
      {t('bots.slack.orca.only', 'Connect only {{name}}', { name: botName })}
    </Button>
  )
}

export function SlackOrcaStep({
  botName,
  step,
  onContinue,
  onOnly
}: {
  botName: string
  step: SlackOrcaStepState
  onContinue: () => void
  onOnly: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="space-y-4">
      {step.already ? (
        <p className="text-sm">
          {t(
            'bots.slack.orca.already',
            '{{workspace}} already has Orca in Slack. Press Allow there to add {{name}}.',
            { workspace: step.teamName ?? step.teamId, name: botName }
          )}
        </p>
      ) : (
        <div className="space-y-1">
          {step.link ? null : (
            <p role="status" className="flex items-center gap-2 text-sm">
              <Loader2 className="size-4 animate-spin" />
              {t('bots.slack.setup.waiting', 'Waiting for Slack…')}
            </p>
          )}
          <p className="text-sm text-muted-foreground">
            {t(
              'bots.slack.orca.waitingDetail',
              'Finish in Slack. If an admin has to approve Orca, come back here once they do.'
            )}
          </p>
        </div>
      )}
      <DialogFooter className="items-center">
        {step.already && step.teamName ? null : (
          <SlackConnectOnlyButton botName={botName} disabled={step.busy} onClick={onOnly} />
        )}
        <Button autoFocus={step.already} disabled={step.busy} onClick={onContinue}>
          {t('bots.slack.orca.continue', 'Continue in Slack')}
        </Button>
      </DialogFooter>
    </div>
  )
}

/** An admin has to approve this bot by itself. Slack doesn't report their answer, so the person asks. */
export function SlackAdminStep({
  botName,
  step: { teamId, approval, checked, sharedAccountId },
  onSetUp,
  onClose
}: {
  botName: string
  step: SlackAdminStepState
  onSetUp: (teamId: string, sharedAccountId?: string, press?: SlackAdminPress) => Promise<void>
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [words, label] = {
    needed: [
      t('bots.slack.orca.ownApproval', 'Slack wants {{name}} approved separately.', {
        name: botName
      }),
      t('bots.slack.admin.ask', 'Ask your admin')
    ],
    requested: [
      checked
        ? t('bots.slack.admin.noAnswer', 'Your Slack admin hasn’t answered yet.')
        : t('bots.slack.admin.asked', 'Your Slack admin has been notified.'),
      t('bots.slack.admin.check', 'Check again')
    ],
    denied: [
      t(
        'bots.slack.admin.denied',
        'Slack didn’t allow this. Only your Slack admin can change that.'
      ),
      t('bots.slack.setup.retry', 'Try again')
    ]
  }[approval]
  const ask = approval === 'needed'
  const press = { needed: 'ask', requested: 'check', denied: undefined } as const
  return (
    <div className="space-y-4">
      <p role={approval === 'denied' ? 'alert' : 'status'} className="text-sm">
        {words}
      </p>
      <DialogFooter>
        {ask ? null : (
          <Button variant="ghost" onClick={onClose}>
            {t('bots.slack.setup.close', 'Close')}
          </Button>
        )}
        {/* Not focused first: a stray Enter would message the admin. */}
        <Button
          variant={ask ? 'default' : 'outline'}
          onClick={() => void onSetUp(teamId, sharedAccountId, press[approval])}
        >
          {label}
        </Button>
      </DialogFooter>
    </div>
  )
}
