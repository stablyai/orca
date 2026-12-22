import type React from 'react'
import { useMemo } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { engineTicketSlug } from '../../../../packages/quibo/src/workers/worker-list'
import {
  getWorktreeExecutionHostId,
  parseExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { TicketChangesView } from '../quibo-tickets/TicketChangesView'
import { TicketPage } from '../quibo-tickets/TicketPage'
import { useTicketChanges, type TicketChangesQuestion } from '../quibo-tickets/use-ticket-changes'
import { checkedHttpsUrl } from './quibo-https-url'
import { workspacesByTicketSlug } from './quibo-pipeline-rows'
import type { QuiboSourcedTicket } from './quibo-work-items'
import { useQuiboPipelineReviews, type QuiboTicketWorkspace } from './use-quibo-pipeline-reviews'

function useTicketWorkspace(ticket: QuiboSourcedTicket): QuiboTicketWorkspace | null {
  const repos = useAppStoreKey('repos')
  const worktreesByRepo = useAppStoreKey('worktreesByRepo')
  const slug = engineTicketSlug(ticket)
  return useMemo(() => {
    const open = (repos ?? []).flatMap((repo) =>
      (worktreesByRepo?.[repo.id] ?? [])
        .filter((worktree) => !worktree.isArchived)
        .map((worktree) => ({ ...worktree, repo, worktree }))
    )
    return workspacesByTicketSlug(open).get(slug) ?? null
  }, [repos, worktreesByRepo, slug])
}

function ChangesTab({
  question,
  onOpenUrl
}: {
  question: TicketChangesQuestion
  onOpenUrl: (url: string) => void
}): React.JSX.Element {
  return (
    <TicketChangesView
      state={useTicketChanges(question)}
      prUrl={question.prUrl}
      onOpenUrl={onOpenUrl}
    />
  )
}

type QuiboTicketDetailProps = {
  ticket: QuiboSourcedTicket
  status: string
  /** Used when the ticket's open workspace knows no pull request. */
  prUrl: string | null
  onOpenUrl: (url: string) => void
  onBack: () => void
}

/** The ticket page, opened from a row of Pipeline or Tasks. */
export function QuiboTicketDetail({
  ticket,
  status,
  prUrl,
  onOpenUrl,
  onBack
}: QuiboTicketDetailProps): React.JSX.Element {
  const t = useTranslate()
  const workspace = useTicketWorkspace(ticket)
  const reviews = useQuiboPipelineReviews(
    useMemo(() => (workspace ? [workspace] : []), [workspace])
  )
  const { source } = ticket

  // The computer with the workspace can compare it; without one, the computer the ticket came from.
  const host =
    workspace &&
    parseExecutionHostId(getWorktreeExecutionHostId(workspace.worktree, workspace.repo))
  const environmentId = workspace
    ? host?.kind === 'runtime'
      ? host.environmentId
      : null
    : source?.target.kind === 'environment'
      ? source.target.environmentId
      : null
  const review = workspace && reviews.get(workspace.worktree.id)
  const question: TicketChangesQuestion | null = source && {
    environmentId,
    orgName: source.orgName,
    ticketId: ticket.id,
    title: ticket.title,
    workspaceId: workspace?.worktree.id ?? null,
    prUrl: checkedHttpsUrl(review?.url) ?? prUrl
  }
  return (
    <TicketPage
      ticket={{
        id: ticket.cardId,
        title: ticket.title,
        status,
        description:
          ticket.body ||
          t('quibo.shell.tasks.noTicketDescription', 'No description written for this ticket yet.')
      }}
      changes={
        question ? (
          <ChangesTab
            key={JSON.stringify([environmentId, question.workspaceId, question.prUrl])}
            question={question}
            onOpenUrl={onOpenUrl}
          />
        ) : undefined
      }
      initialTab={question ? 'changes' : 'overview'}
      onBack={onBack}
    />
  )
}
