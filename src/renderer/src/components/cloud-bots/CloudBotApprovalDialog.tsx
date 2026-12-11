// Approve a cloud bot's PR in Orca (`approval_required` bots, DESIGN 7.9). The decision is bound to
// the exact head and diff shown here: if either moved, the server refuses it as stale and the
// dialog asks for a fresh look instead of approving something unseen.
import React, { useState } from 'react'
import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { InlineError } from '@/components/ui/inline-error'
import { Skeleton } from '@/components/ui/skeleton'
import { Textarea } from '@/components/ui/textarea'
import { useTranslate } from '@/i18n/use-translate'
import type * as z from 'zod'
import type { ApprovalView } from '../../../../shared/cloud-bots/cloud-bots-conversation-wire'
import type { ReviewDiffResponse } from '../../../../shared/cloud-bots/cloud-bots-inspect-wire'
import type { CloudBotsFailure } from '../../../../shared/cloud-bots-ipc/cloud-bots-ipc-contract'
import { cloudBotsFailureCopy } from './cloud-bots-call'
import { CloudBotReviewDiff } from './CloudBotReviewDiff'
import { shortSha } from './cloud-bot-run-actions'
import type { CloudBotsQuery } from './use-cloud-bots-query'

type ReviewDiff = z.infer<typeof ReviewDiffResponse>
export type CloudBotDecision = 'approve' | 'reject' | 'request_changes'

/** The diff on screen is still the one the approval was opened for. */
export function diffMatchesBinding(approval: ApprovalView, diff: ReviewDiff): boolean {
  const binding = approval.binding
  return Boolean(
    binding && binding.headSha === diff.headSha && binding.diffSha256 === diff.diffSha256
  )
}

export function CloudBotApprovalDialog({
  open,
  onOpenChange,
  approval,
  diff,
  onDecide,
  initialFailure
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  approval: ApprovalView
  diff: CloudBotsQuery<ReviewDiff>
  /** Sends the decision bound to the diff shown; resolves with the server's refusal, if any. */
  onDecide: (
    decision: CloudBotDecision,
    diff: ReviewDiff,
    note: string
  ) => Promise<CloudBotsFailure | null>
  /** Fixtures show a refusal without a click. */
  initialFailure?: CloudBotsFailure
}): React.JSX.Element {
  const t = useTranslate()
  const [note, setNote] = useState('')
  const [deciding, setDeciding] = useState<CloudBotDecision | null>(null)
  const [failure, setFailure] = useState<CloudBotsFailure | null>(initialFailure ?? null)
  const ready = diff.state === 'ready' ? diff.value : null
  const stale =
    failure?.code === 'approval_stale' ||
    approval.state === 'stale' ||
    (ready !== null && !diffMatchesBinding(approval, ready))
  const decide = async (decision: CloudBotDecision): Promise<void> => {
    if (!ready || deciding) {
      return
    }
    setDeciding(decision)
    const refused = await onDecide(decision, ready, note.trim())
    setDeciding(null)
    setFailure(refused)
    if (!refused) {
      onOpenChange(false)
    }
  }
  const binding = approval.binding
  return (
    <Dialog open={open} onOpenChange={(next) => (deciding ? undefined : onOpenChange(next))}>
      <DialogContent
        surface="security"
        scrollable
        // Focus stays on the dialog, not on a decision: Enter must never approve unseen.
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          if (event.currentTarget instanceof HTMLElement) {
            event.currentTarget.focus()
          }
        }}
        className="max-h-[calc(100dvh-2rem)] sm:max-w-2xl"
      >
        <DialogHeader>
          <DialogTitle>{t('cloudBots.approval.title', 'Approve this pull request?')}</DialogTitle>
          <DialogDescription>
            {binding
              ? t('cloudBots.approval.binding', '{{repo}} · into {{base}} · at {{head}}', {
                  repo: binding.repoFullName,
                  base: binding.baseRef,
                  head: shortSha(binding.headSha)
                })
              : approval.prompt}
          </DialogDescription>
        </DialogHeader>
        {diff.state === 'loading' ? (
          <div className="space-y-2">
            <Skeleton className="h-4 w-40" />
            <Skeleton className="h-24 w-full" />
          </div>
        ) : diff.state === 'error' ? (
          <InlineError
            title={t('cloudBots.approval.diffFailed', 'Couldn’t load the changes.')}
            detail={cloudBotsFailureCopy(diff.failure, t)}
            retryLabel={t('cloudBots.retry', 'Retry')}
            onRetry={diff.reload}
          />
        ) : (
          <CloudBotReviewDiff diff={diff.value} />
        )}
        {stale ? (
          <InlineError
            tone="warning"
            title={t('cloudBots.approval.stale', 'The changes moved since this opened.')}
            detail={t('cloudBots.approval.staleDetail', 'Review the new changes before deciding.')}
            retryLabel={t('cloudBots.approval.reload', 'Load new changes')}
            onRetry={() => {
              setFailure(null)
              diff.reload()
            }}
          />
        ) : failure ? (
          <InlineError title={cloudBotsFailureCopy(failure, t)} />
        ) : null}
        <Textarea
          rows={2}
          value={note}
          aria-label={t('cloudBots.approval.note', 'Note')}
          placeholder={t('cloudBots.approval.notePlaceholder', 'Note for the bot (optional)')}
          onChange={(event) => setNote(event.target.value)}
        />
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={!ready || stale || deciding !== null}
            onClick={() => void decide('reject')}
          >
            {t('cloudBots.approval.reject', 'Reject')}
          </Button>
          <Button
            type="button"
            variant="secondary"
            disabled={!ready || stale || deciding !== null}
            onClick={() => void decide('request_changes')}
          >
            {t('cloudBots.approval.requestChanges', 'Request changes')}
          </Button>
          <Button
            type="button"
            disabled={!ready || stale || deciding !== null}
            onClick={() => void decide('approve')}
          >
            {deciding === 'approve' ? <Loader2 className="size-4 animate-spin" /> : null}
            {t('cloudBots.approval.approve', 'Approve and open PR')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
