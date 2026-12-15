import { useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { ConfirmationDontAskAgain } from '@/components/dismiss/confirmation/ConfirmationDialogSurface'
import { useTranslate } from '@/i18n/use-translate'
import type { ManualAccountSwitchPrompt } from '@/lib/provider-accounts/manual-account-switch-prompt'
import type {
  ManualAccountSwitchAnswerAction,
  ManualAccountSwitchCounts
} from '../../../../../shared/agent-accounts/manual-account-switch-types'
import { ManualAccountSwitchBlockedLines } from './ManualAccountSwitchBlockedLines'

/** Asks, after a manual account switch, whether running or limit-stopped chats and terminals move. */
export default function ManualAccountSwitchDialog({
  prompt: { owner, result },
  onAnswer
}: {
  prompt: ManualAccountSwitchPrompt
  onAnswer: (action: ManualAccountSwitchAnswerAction, remember: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [remember, setRemember] = useState(false)
  // limitStopped and busy come from hosts that report them; both are part of chats and terminals.
  const counts: ManualAccountSwitchCounts & Partial<Record<'limitStopped' | 'busy', number>> =
    result.counts
  const { chats, terminals, workers, limitStopped = 0, busy } = counts
  const account = result.targetLabel
  const allStopped = limitStopped > 0 && limitStopped >= chats + terminals
  const showBusy = busy === undefined ? !allStopped : busy > 0
  const title =
    terminals === 0
      ? t('accounts.manualSwitch.titleChats', 'Move {{count}} chats to {{account}}?', {
          count: chats,
          account,
          defaultValue_one: 'Move {{count}} chat to {{account}}?'
        })
      : chats === 0
        ? t('accounts.manualSwitch.titleTerminals', 'Move {{count}} terminals to {{account}}?', {
            count: terminals,
            account,
            defaultValue_one: 'Move {{count}} terminal to {{account}}?'
          })
        : t('accounts.manualSwitch.title', 'Move {{count}} chats and terminals to {{account}}?', {
            count: chats + terminals,
            account
          })
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) {
          onAnswer('keep', false)
        }
      }}
    >
      <DialogContent size="confirm">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {allStopped ? (
              <span className="block">
                {t('accounts.manualSwitch.allStopped', 'All stopped by a usage limit.')}
              </span>
            ) : (
              limitStopped > 0 && (
                <span className="block">
                  {t('accounts.manualSwitch.someStopped', '{{count}} stopped by a usage limit.', {
                    count: limitStopped
                  })}
                </span>
              )
            )}
            {showBusy && (
              <span className="block">
                {t(
                  'accounts.manualSwitch.body',
                  'Busy ones finish their current turn first. Unsent input is kept.'
                )}
              </span>
            )}
            {workers > 0 && (
              <span className="block">
                {t('accounts.manualSwitch.workers', 'Includes {{count}} workers.', {
                  count: workers,
                  defaultValue_one: 'Includes {{count}} worker.'
                })}
              </span>
            )}
          </DialogDescription>
        </DialogHeader>
        {result.blocked.length > 0 && (
          <ManualAccountSwitchBlockedLines
            owner={owner}
            blocked={result.blocked}
            counted
            onOpenSetting={() => onAnswer('keep', false)}
          />
        )}
        <DialogFooter
          start={<ConfirmationDontAskAgain checked={remember} onCheckedChange={setRemember} />}
        >
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => onAnswer('keep', remember)}
          >
            {t('accounts.manualSwitch.keep', "Don't move")}
          </Button>
          <Button type="button" size="sm" autoFocus onClick={() => onAnswer('move', remember)}>
            {t('accounts.manualSwitch.move', 'Move')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
