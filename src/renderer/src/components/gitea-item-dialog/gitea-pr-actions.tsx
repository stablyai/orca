import { useState } from 'react'
import { LoaderCircle, MessageSquareText, MoreHorizontal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Textarea } from '@/components/ui/textarea'
import { giteaApiFor } from '@/runtime/repository-gitea/gitea-owner-api'
import type { GiteaIssueScope } from '@/store/slices/gitea/gitea'
import { useTranslate } from '@/i18n/use-translate'
import type {
  GiteaPullRequestDetail,
  GiteaPullRequestUpdate,
  GiteaReviewEvent
} from '#shared/gitea/gitea-types'
import { runGiteaMutation } from './gitea-mutation'
import { scoped } from './gitea-pr-request-scope'

// Gitea's default WORK_IN_PROGRESS_PREFIXES; a draft is ready once its title drops the prefix.
const WIP_PREFIX = /^\s*(?:WIP:|\[WIP\])\s*/i

type GiteaPrActionsProps = {
  scope: GiteaIssueScope
  number: number
  detail: GiteaPullRequestDetail | null
  onChanged: () => Promise<void>
  onReviewRefused: () => Promise<boolean>
}

export function GiteaPrActions({
  scope,
  number,
  detail,
  onChanged,
  onReviewRefused
}: GiteaPrActionsProps): React.JSX.Element | null {
  const t = useTranslate()
  const [pending, setPending] = useState<string | null>(null)
  const [reviewOpen, setReviewOpen] = useState(false)
  const [reviewBody, setReviewBody] = useState('')

  if (!detail || detail.state === 'merged') {
    return null
  }
  const isOpen = detail.state === 'open' || detail.state === 'draft'
  const readyTitle = detail.state === 'draft' ? detail.title.replace(WIP_PREFIX, '') : null

  const update = async (key: string, updates: GiteaPullRequestUpdate): Promise<void> => {
    setPending(key)
    const ok = await runGiteaMutation(
      () => giteaApiFor(scope).prUpdate(scoped(scope, { number, updates })),
      t('auto.components.gitea.pr.actions.updateFailed', 'Failed to update pull request.')
    )
    if (ok) {
      await onChanged()
    }
    setPending(null)
  }

  const review = async (event: GiteaReviewEvent): Promise<void> => {
    setPending(event)
    const ok = await runGiteaMutation(
      () =>
        giteaApiFor(scope).prSubmitReview(
          scoped(scope, { number, event, body: reviewBody, headSha: detail.headSha })
        ),
      t('auto.components.gitea.pr.actions.reviewFailed', 'Failed to submit review.')
    )
    setPending(null)
    if (ok) {
      setReviewBody('')
      setReviewOpen(false)
      await onChanged()
    } else {
      await onReviewRefused()
    }
  }

  const needsBody = !reviewBody.trim()
  return (
    <div className="flex items-center gap-1">
      {isOpen ? (
        <Popover open={reviewOpen} onOpenChange={setReviewOpen}>
          <PopoverTrigger asChild>
            <Button variant="outline" size="sm" disabled={pending !== null}>
              <MessageSquareText className="size-3.5" />
              {t('auto.components.gitea.pr.actions.review', 'Review')}
            </Button>
          </PopoverTrigger>
          <PopoverContent align="end" className="w-80">
            <div className="flex flex-col gap-2 p-3">
              <Textarea
                value={reviewBody}
                onChange={(event) => setReviewBody(event.target.value)}
                rows={4}
                disabled={pending !== null}
                placeholder={t(
                  'auto.components.gitea.pr.actions.reviewPlaceholder',
                  'Leave a review comment'
                )}
                aria-label={t('auto.components.gitea.pr.actions.review', 'Review')}
              />
              <div className="flex flex-wrap justify-end gap-1">
                {(
                  [
                    [
                      'COMMENT',
                      t('auto.components.gitea.pr.actions.comment', 'Comment'),
                      needsBody
                    ],
                    [
                      'REQUEST_CHANGES',
                      t('auto.components.gitea.pr.actions.requestChanges', 'Request changes'),
                      needsBody
                    ],
                    ['APPROVED', t('auto.components.gitea.pr.actions.approve', 'Approve'), false]
                  ] as const
                ).map(([event, label, disabled]) => (
                  <Button
                    key={event}
                    size="xs"
                    variant={event === 'APPROVED' ? 'default' : 'outline'}
                    disabled={disabled || pending !== null || !detail.headSha}
                    onClick={() => void review(event)}
                  >
                    {pending === event ? <LoaderCircle className="size-3.5 animate-spin" /> : null}
                    {label}
                  </Button>
                ))}
              </div>
            </div>
          </PopoverContent>
        </Popover>
      ) : null}
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            disabled={pending !== null}
            aria-label={t('auto.components.gitea.pr.actions.more', 'More pull request actions')}
          >
            {pending && !reviewOpen ? (
              <LoaderCircle className="size-4 animate-spin" />
            ) : (
              <MoreHorizontal className="size-4" />
            )}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {readyTitle !== null && readyTitle !== detail.title && readyTitle.trim() ? (
            <DropdownMenuItem onSelect={() => void update('ready', { title: readyTitle })}>
              {t('auto.components.gitea.pr.actions.markReady', 'Mark ready for review')}
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuItem
            onSelect={() => void update('state', { state: isOpen ? 'closed' : 'open' })}
          >
            {isOpen
              ? t('auto.components.gitea.pr.actions.close', 'Close pull request')
              : t('auto.components.gitea.pr.actions.reopen', 'Reopen pull request')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}
