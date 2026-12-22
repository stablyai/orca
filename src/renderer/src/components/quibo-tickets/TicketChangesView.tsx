import type React from 'react'
import { LoaderCircle, MessageSquare, Workflow } from 'lucide-react'
import CommentMermaidBlock from '@/components/comment-markdown/CommentMermaidBlock'
import { Button } from '@/components/ui/button'
import { DelayedLoadingStatus } from '@/components/ui/DelayedLoadingStatus'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  parseQuiboPullRequestUrl,
  type QuiboPullRequestRef,
  type QuiboTicketChanges,
  type QuiboTicketDiagrams
} from '../../../../shared/quibo/ticket-changes'
import { filesByAreaDiagram } from '../../../../shared/quibo/ticket-diagrams'
import type { TicketChangesState } from './use-ticket-changes'

const shortOid = (oid: string): string => oid.slice(0, 7)

function Notice({
  tone = 'plain',
  title,
  detail
}: {
  tone?: 'plain' | 'warning' | 'error'
  title: string
  detail?: string
}): React.JSX.Element {
  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      className={cn(
        'rounded-md border px-3 py-2 text-xs',
        tone === 'warning'
          ? 'border-status-warning-border bg-status-warning-background'
          : 'border-border bg-card'
      )}
    >
      <div className={cn('font-medium', tone === 'error' && 'text-destructive')}>{title}</div>
      {detail ? <div className="mt-0.5 break-words text-muted-foreground">{detail}</div> : null}
    </div>
  )
}

function nothingToCompareDetail(
  reason: Extract<QuiboTicketChanges, { status: 'nothing-to-compare' }>['reason'],
  t: Translate
): string {
  switch (reason) {
    case 'no-git':
      return t('quibo.ticket.changes.noGit', 'This ticket’s folder is not a Git repository.')
    case 'no-branch':
      return t(
        'quibo.ticket.changes.noBranch',
        'This ticket has no open workspace and no pull request on GitHub.'
      )
    case 'no-base':
      return t('quibo.ticket.changes.noBase', 'Quibo found no base branch to compare with.')
  }
}

function ChangesNotice({ changes }: { changes: QuiboTicketChanges }): React.JSX.Element | null {
  const t = useTranslate()
  switch (changes.status) {
    case 'ready':
      return changes.files.length > 0 ? null : (
        <Notice
          title={t('quibo.ticket.changes.nothing', 'There is nothing to compare')}
          detail={t('quibo.ticket.changes.noFiles', 'The branch has no committed changes yet.')}
        />
      )
    case 'nothing-to-compare':
      return (
        <Notice
          title={t('quibo.ticket.changes.nothing', 'There is nothing to compare')}
          detail={nothingToCompareDetail(changes.reason, t)}
        />
      )
    case 'needs-update':
      return (
        <Notice
          title={t('quibo.ticket.changes.needsUpdate', 'This computer needs a newer version')}
          detail={t(
            'quibo.ticket.changes.needsUpdateHint',
            'Quibo on that computer cannot compare a ticket’s changes yet. Update it to see them.'
          )}
        />
      )
    case 'unavailable':
      return (
        <Notice
          tone="error"
          title={t('quibo.ticket.changes.unavailable', 'Could not read the changes')}
          detail={changes.error}
        />
      )
  }
}

function Section({
  title,
  hint,
  source
}: {
  title: string
  hint?: string
  source: string
}): React.JSX.Element {
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-sm font-medium">
        {title}
        {hint ? (
          <span className="ml-2 text-xs font-normal text-muted-foreground">{hint}</span>
        ) : null}
      </h3>
      <div className="overflow-x-auto rounded-md border border-border bg-card p-3 text-xs scrollbar-sleek">
        <CommentMermaidBlock key={source} content={source} />
      </div>
    </section>
  )
}

function AgentDiagrams({ diagrams }: { diagrams: QuiboTicketDiagrams }): React.JSX.Element {
  const t = useTranslate()
  const commit = shortOid(diagrams.headOid)
  return (
    <>
      <Section
        title={t('quibo.ticket.changes.flow', 'Changed flow')}
        hint={
          diagrams.agentLabel
            ? t('quibo.ticket.changes.writtenBy', 'Written by {{agent}} from commit {{commit}}', {
                agent: diagrams.agentLabel,
                commit
              })
            : t('quibo.ticket.changes.writtenFrom', 'Written by an agent from commit {{commit}}', {
                commit
              })
        }
        source={diagrams.sequence}
      />
      <Section
        title={t('quibo.ticket.changes.beforeAfter', 'Before and after')}
        source={diagrams.beforeAfter}
      />
      {diagrams.partial ? (
        <p className="text-xs text-muted-foreground">
          {t(
            'quibo.ticket.changes.partial',
            'The diff was too large to read whole, so these two diagrams may miss parts.'
          )}
        </p>
      ) : null}
    </>
  )
}

function PostToPullRequest({
  pull,
  state,
  onOpenUrl
}: {
  pull: QuiboPullRequestRef
  state: Pick<TicketChangesState, 'running' | 'posting' | 'posted' | 'post'>
  onOpenUrl: (url: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const { running, posting, posted, post } = state
  const place = `${pull.owner}/${pull.repo} #${pull.number}`
  return (
    <section className="flex flex-col gap-2 border-t border-border pt-4">
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="outline" size="sm" disabled={posting || running} onClick={post}>
          {posting ? <LoaderCircle className="animate-spin" /> : <MessageSquare />}
          {posting
            ? t('quibo.ticket.changes.posting', 'Posting to {{place}}…', { place })
            : t('quibo.ticket.changes.post', 'Post to {{place}}', { place })}
        </Button>
        <span className="text-xs text-muted-foreground">
          {t(
            'quibo.ticket.changes.postHint',
            'Posts the three diagrams as one comment. Posting again updates that comment.'
          )}
        </span>
      </div>
      {posted?.ok ? (
        <p role="status" className="text-xs">
          {posted.updated
            ? t('quibo.ticket.changes.postUpdated', 'Comment updated.')
            : t('quibo.ticket.changes.postAdded', 'Comment posted.')}{' '}
          <Button variant="link" size="inlineText" onClick={() => onOpenUrl(posted.url)}>
            {t('quibo.ticket.changes.openComment', 'Open comment')}
          </Button>
        </p>
      ) : posted ? (
        <Notice
          tone="error"
          title={t('quibo.ticket.changes.postFailed', 'Could not post to {{place}}', { place })}
          detail={posted.error}
        />
      ) : null}
    </section>
  )
}

/** What a ticket's change does, in three diagrams. */
export function TicketChangesView({
  state,
  prUrl,
  onOpenUrl
}: {
  state: TicketChangesState
  prUrl: string | null
  onOpenUrl: (url: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const { changes, diagrams: known, running, make } = state
  if (!changes) {
    return (
      <div className="p-4">
        <DelayedLoadingStatus label={t('quibo.ticket.changes.loading', 'Reading the changes…')} />
      </div>
    )
  }
  const ready = changes.status === 'ready' && changes.files.length > 0 ? changes : null
  const diagrams = known?.diagrams ?? null
  const failed = !running && known?.run.state === 'failed' ? known.run.error : null
  const outdated = Boolean(ready && diagrams && ready.headOid !== diagrams.headOid)
  const pull = parseQuiboPullRequestUrl(prUrl)
  return (
    <div data-testid="quibo-ticket-changes" className="flex flex-col gap-5 p-4">
      <ChangesNotice changes={changes} />
      {ready ? (
        <>
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-xs text-muted-foreground">
              {ready.source === 'workspace'
                ? t(
                    'quibo.ticket.changes.fromWorkspace',
                    'Workspace branch at commit {{commit}}, compared with {{base}}',
                    { commit: shortOid(ready.headOid), base: ready.base }
                  )
                : t(
                    'quibo.ticket.changes.fromPullRequest',
                    'Pull request at commit {{commit}}, compared with {{base}}',
                    { commit: shortOid(ready.headOid), base: ready.base }
                  )}
            </span>
            <Button
              size="sm"
              variant={diagrams && !outdated ? 'outline' : 'default'}
              className="ml-auto"
              disabled={running || !known}
              onClick={make}
            >
              {running ? <LoaderCircle className="animate-spin" /> : <Workflow />}
              {running
                ? t('quibo.ticket.changes.making', 'Making diagrams…')
                : diagrams
                  ? t('quibo.ticket.changes.makeAgain', 'Make again')
                  : t('quibo.ticket.changes.make', 'Make diagrams')}
            </Button>
          </div>
          <Section
            title={t('quibo.ticket.changes.files', 'Files by area')}
            hint={t('quibo.ticket.changes.filesHint', 'From the diff')}
            source={filesByAreaDiagram(ready.files)}
          />
        </>
      ) : null}
      {running ? (
        <Notice
          title={t('quibo.ticket.changes.runningTitle', 'An agent is reading the diff')}
          detail={t(
            'quibo.ticket.changes.runningHint',
            'It draws the changed flow and the before and after. This can take a minute or two, and you can leave this page.'
          )}
        />
      ) : null}
      {failed !== null ? (
        <Notice
          tone="error"
          title={t('quibo.ticket.changes.failed', 'The agent could not make the diagrams')}
          detail={failed}
        />
      ) : null}
      {outdated && diagrams && ready ? (
        <Notice
          tone="warning"
          title={t('quibo.ticket.changes.outdated', 'The diagrams below are outdated')}
          detail={t(
            'quibo.ticket.changes.outdatedHint',
            'They describe commit {{old}}. The branch is now at {{current}}.',
            { old: shortOid(diagrams.headOid), current: shortOid(ready.headOid) }
          )}
        />
      ) : null}
      {diagrams ? (
        <AgentDiagrams diagrams={diagrams} />
      ) : ready && known && !running ? (
        <Notice
          title={t('quibo.ticket.changes.notMade', 'Changed flow, and before and after')}
          detail={t(
            'quibo.ticket.changes.notMadeHint',
            'An agent draws these two from the diff. It starts only when you press Make diagrams.'
          )}
        />
      ) : null}
      {diagrams && pull ? (
        <PostToPullRequest pull={pull} state={state} onOpenUrl={onOpenUrl} />
      ) : diagrams ? (
        <p className="border-t border-border pt-4 text-xs text-muted-foreground">
          {t(
            'quibo.ticket.changes.noPullRequest',
            'This ticket has no pull request on GitHub, so there is nowhere to post the diagrams.'
          )}
        </p>
      ) : null}
    </div>
  )
}
