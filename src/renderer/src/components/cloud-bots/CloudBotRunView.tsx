// One cloud bot run, as the server reports it: phase, who pays, tasks and their PRs, any takeover,
// and the actions the caller holds. Children (Needs-you items for this run) sit under the header.
import React from 'react'
import { ArrowLeft, GitBranch } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { InlineError } from '@/components/ui/inline-error'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import type { RunDetail } from '../../../../shared/cloud-bots/cloud-bots-run-wire'
import { CloudBotPhaseBadge } from './CloudBotPhaseBadge'
import { CloudBotRunTasks } from './CloudBotRunTasks'
import { CloudBotRunArtifacts } from './CloudBotRunArtifacts'
import { CloudBotWorkspaceBanner } from './CloudBotWorkspaceBanner'
import { blockerText } from './cloud-bot-run-copy'
import { cloudBotWaitCopy } from './cloud-bot-wait-copy'
import type { NeedsYouItem } from '../../../../shared/cloud-bots/cloud-bots-conversation-wire'
import {
  cloudBotHandbackSavedLine,
  cloudBotReviewLine,
  myHandbackSaved
} from './cloud-bot-run-workspace-copy'
import { isTerminalPhase, runCapabilities, type CloudBotRunActions } from './cloud-bot-run-actions'
import { cloudBotLoginProvider } from './cloud-bot-login-provider'

function sourceLabel(source: RunDetail['source'], t: Translate): string {
  switch (source) {
    case 'slack':
      return 'Slack'
    case 'linear':
      return 'Linear'
    case 'github':
      return 'GitHub'
    case 'schedule':
      return t('cloudBots.source.schedule', 'a schedule')
    case 'orca':
    case 'unknown':
      return 'Orca'
  }
}

function payerLine(run: RunDetail, meUserId: string | null, t: Translate): string | null {
  const payer = run.payer
  if (!payer) {
    return null
  }
  if (payer.kind === 'bot_secret') {
    return t('cloudBots.payer.teamKey', 'Uses the team’s API key')
  }
  const provider = cloudBotLoginProvider(payer.agent)
  if (payer.holderUserId && payer.holderUserId === meUserId) {
    return t('cloudBots.payer.mineAgent', 'Runs on your {{provider}} login', { provider })
  }
  return payer.holderName
    ? t('cloudBots.payer.holderAgent', 'Runs on {{name}}’s {{provider}} login', {
        name: payer.holderName,
        provider
      })
    : null
}

export function CloudBotRunView({
  run,
  meUserId,
  actions,
  onBack,
  children,
  blockers,
  now
}: {
  run: RunDetail
  meUserId: string | null
  actions: CloudBotRunActions
  onBack?: () => void
  children?: React.ReactNode
  /**
   * This run's blocker Needs-you items (splitRunBlockers), shown under "Blocked" with their server
   * text. Absent or empty for a reader the server sends none: just "Blocked".
   */
  blockers?: readonly NeedsYouItem[]
  /** Fixtures pin the clock. */
  now?: number
}): React.JSX.Element {
  const t = useTranslate()
  const locale = useIntlLocale()
  const can = runCapabilities(run)
  const terminal = isTerminalPhase(run.phase)
  const wait = cloudBotWaitCopy(run.waitReason, t)
  const review = cloudBotReviewLine(run, t, locale)
  const saved = myHandbackSaved(run, meUserId)
  const payer = payerLine(run, meUserId, t)
  const minutes = Math.round(run.usage.computeMs / 60_000)
  const continuable = run.workspaces.find((workspace) => workspace.workHeadSha)
  const pending = actions.pending ?? new Set<string>()
  return (
    <div className="flex min-h-0 flex-col gap-4">
      <div className="space-y-1.5">
        {onBack ? (
          <Button type="button" variant="ghost" size="xs" className="-ml-2" onClick={onBack}>
            <ArrowLeft aria-hidden />
            {t('cloudBots.run.back', 'Runs')}
          </Button>
        ) : null}
        <div className="flex items-start gap-2">
          <h3 className="min-w-0 flex-1 text-base font-semibold break-words">
            {run.title ??
              t('cloudBots.run.untitled', 'Run from {{source}}', {
                source: sourceLabel(run.source, t)
              })}
          </h3>
          <CloudBotPhaseBadge phase={run.phase} />
        </div>
        <p className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
          <GitBranch aria-hidden className="size-3" />
          <span className="font-mono">{run.repoFullName}</span>
          <span aria-hidden>·</span>
          <span className="font-mono">{run.baseRef}</span>
          {payer ? (
            <>
              <span aria-hidden>·</span>
              <span>{payer}</span>
            </>
          ) : null}
          {minutes > 0 ? (
            <>
              <span aria-hidden>·</span>
              <span>
                {t('cloudBots.run.minutes', '{{count}} min of cloud time', {
                  count: minutes,
                  defaultValue_one: '{{count}} min of cloud time'
                })}
              </span>
            </>
          ) : null}
        </p>
        {wait && !terminal && run.phase !== 'waiting_review' ? (
          <p className="text-sm">{wait}</p>
        ) : null}
        {review ? <p className="text-sm">{review}</p> : null}
        {blockers?.length && !terminal ? (
          <ul className="space-y-1 text-sm text-muted-foreground">
            {blockers.map((item) => (
              <li key={item.approval?.approvalId ?? item.title} className="break-words">
                {blockerText(item)}
              </li>
            ))}
          </ul>
        ) : null}
        {run.outcomeSummary ? <p className="text-sm">{run.outcomeSummary}</p> : null}
      </div>
      {run.phase === 'delivery_failed' ? (
        <InlineError
          tone="warning"
          title={t(
            'cloudBots.run.deliveryFailed',
            'The work finished, but its reply didn’t reach {{source}}.',
            {
              source: sourceLabel(run.source, t)
            }
          )}
          detail={t('cloudBots.run.deliveryFailedDetail', 'Its results are here and on GitHub.')}
        />
      ) : null}
      {run.stop && !terminal ? (
        <p role="status" className="text-sm text-muted-foreground">
          {t('cloudBots.run.stopping', 'Stopping. Work already pushed is kept.')}
        </p>
      ) : null}
      {run.workspaces.map((workspace) => (
        <CloudBotWorkspaceBanner
          key={workspace.workspaceId}
          run={run}
          workspace={workspace}
          meUserId={meUserId}
          actions={actions}
        />
      ))}
      {saved.map((entry) => (
        <p key={entry.sandboxId} className="text-sm">
          {cloudBotHandbackSavedLine(entry, t)}
        </p>
      ))}
      {children}
      <section className="space-y-1">
        <h4 className="text-xs font-medium text-muted-foreground">
          {t('cloudBots.run.tasks', 'Tasks')}
        </h4>
        <CloudBotRunTasks run={run} actions={actions} now={now} />
      </section>
      <CloudBotRunArtifacts run={run} />
      {(can.operate && !terminal && actions.stop) ||
      (continuable && actions.continueInOwnWorkspace) ? (
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-3">
          {continuable && can.inspect && actions.continueInOwnWorkspace ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => actions.continueInOwnWorkspace!(continuable)}
            >
              {t('cloudBots.run.continue', 'Continue in my own workspace')}
            </Button>
          ) : null}
          {can.operate && !terminal && actions.stop ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={Boolean(run.stop) || pending.has('stop')}
              onClick={actions.stop}
            >
              {t('cloudBots.run.stop', 'Stop run')}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
