import { ArrowRightLeft } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { DialogCancel } from '@/components/ui/dialog-parts'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { ClaudeAccountMovePrompt } from '@/lib/provider-accounts/claude-account-move-prompt'

/** Asks whether the sessions left on other accounts follow the one just picked. */
export default function AccountMoveDialog({
  prompt
}: {
  prompt: ClaudeAccountMovePrompt
}): React.JSX.Element {
  const t = useTranslate()
  const { accountLabel: account, count } = prompt
  const consequence = moveConsequence(prompt, t)
  return (
    // Closing answers nothing: the sessions stay, and the same pick asks again.
    <Dialog open onOpenChange={(open) => !open && prompt.answer(false)}>
      <DialogContent
        size="confirm"
        initialFocus="cancel"
        data-account-move=""
        {...(consequence ? {} : { 'aria-describedby': undefined })}
      >
        <DialogHeader>
          <DialogTitle>
            {t('accounts.moveSessions.title', 'Move {{count}} sessions to {{account}}?', {
              count,
              account,
              defaultValue_one: 'Move {{count}} session to {{account}}?'
            })}
          </DialogTitle>
          {consequence && <DialogDescription>{consequence}</DialogDescription>}
        </DialogHeader>
        <DialogFooter>
          <DialogCancel>{t('accounts.moveSessions.keep', 'Keep where they are')}</DialogCancel>
          <Button type="button" size="sm" onClick={() => prompt.answer(true)}>
            <ArrowRightLeft className="size-3.5" aria-hidden="true" />
            {t('accounts.moveSessions.move', 'Move all {{count}}', {
              count,
              defaultValue_one: 'Move {{count}} session'
            })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function moveConsequence(
  { count, workingCount, terminalCount }: ClaudeAccountMovePrompt,
  t: Translate
): string | null {
  if (workingCount === 0) {
    return terminalCount > 0
      ? t('accounts.moveSessions.unsentLost', 'Unsent text in terminals will be lost.')
      : null
  }
  if (terminalCount > 0) {
    return t(
      'accounts.moveSessions.interruptedUnsentLost',
      'Running sessions will be interrupted, and unsent text in terminals will be lost.',
      {
        count,
        defaultValue_one:
          'The running session will be interrupted, and unsent text in terminals will be lost.'
      }
    )
  }
  return t('accounts.moveSessions.interrupted', 'Running sessions will be interrupted.', {
    count,
    defaultValue_one: 'The running session will be interrupted.'
  })
}
