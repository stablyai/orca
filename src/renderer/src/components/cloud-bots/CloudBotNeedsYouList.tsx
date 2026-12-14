// What cloud bots wait on you for, in three groups: questions (any asker answers, which unblocks
// the work), reviews (an approval in Orca, `approval_required` bots only), and fixes (a login, a
// merge GitHub refused, a PR whose state is unknown). The server picks the items and their actions.
import React, { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { isScreenSubmitShortcut } from '@/lib/keyboard/screen-submit-shortcut'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import { formatUiRelativeTime } from '@/i18n/relative-time-format'
import { useNow } from '@/lib/window-activity/use-now'
import { useAppStore } from '@/store'
import { useOrgRoster } from '../billing/team/use-org-roster'
import { memberNamesById, needsYouTitle } from './cloud-bot-needs-you-title'
import type { NeedsYouItem } from '../../../../shared/cloud-bots/cloud-bots-conversation-wire'
import {
  cloudBotMergeBlockerCopy,
  cloudBotNeedsYouGroup,
  type CloudBotNeedsYouGroup
} from './cloud-bot-run-copy'

export type CloudBotNeedsYouHandlers = {
  answer: (item: NeedsYouItem, text: string) => Promise<boolean>
  review: (item: NeedsYouItem) => void
  /** A server action other than answer and approve, e.g. `check_again` or `use_my_login`. */
  act: (item: NeedsYouItem, action: string) => void
  openRun?: (item: NeedsYouItem) => void
  pending?: ReadonlySet<string>
}

export function needsYouItemKey(item: NeedsYouItem): string {
  const subject =
    item.approval?.approvalId ??
    item.publication?.publicationId ??
    item.runId ??
    (item.slackTeamId ? `${item.botId}:${item.slackTeamId}` : item.botId)
  // One run can hold several kept disks or ended takeovers: their workspace and disk tell them apart.
  return [item.kind, subject, item.workspaceId, item.saved?.sandboxId].filter(Boolean).join(':')
}

function actionLabel(action: string, t: Translate, kind?: NeedsYouItem['kind']): string | null {
  if (action === 'open_settings' && kind === 'slack_grant_needed') {
    return t('cloudBots.needs.openSlackSettings', 'Open Slack settings')
  }
  switch (action) {
    case 'check_again':
      return t('cloudBots.needs.checkAgain', 'Check again')
    case 'use_my_login':
    case 'accept':
      return t('cloudBots.needs.useMyLogin', 'Use my login')
    case 'ask_member':
      return t('cloudBots.needs.askMember', 'Ask a member')
    case 'publish':
      return t('cloudBots.needs.publish', 'Open PR')
    case 'dismiss':
      return t('cloudBots.needs.dismiss', 'Dismiss')
    case 'continue_in_own_workspace':
      return t('cloudBots.run.continue', 'Continue in my own workspace')
    case 'reverify':
      return t('cloudBots.merge.reverify', 'Merge the new head')
    case 'open_settings':
      return t('cloudBots.needs.openSettings', 'Settings')
    case 'open_saved_work':
      return t('cloudBots.needs.openSavedWork', 'Open old workspace')
    case 'link_github':
      return t('cloudBots.needs.linkGithub', 'Link GitHub')
    default:
      return null
  }
}

function QuestionItem({
  item,
  handlers,
  trailing
}: {
  item: NeedsYouItem
  handlers: CloudBotNeedsYouHandlers
  trailing?: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const send = async (): Promise<void> => {
    const answer = text.trim()
    if (!answer || sending) {
      return
    }
    setSending(true)
    const sent = await handlers.answer(item, answer)
    setSending(false)
    if (sent) {
      setText('')
    }
  }
  return (
    <form
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault()
        void send()
      }}
    >
      <div className="flex items-start gap-2">
        <p className="min-w-0 flex-1 pt-0.5 text-sm whitespace-pre-wrap">
          {item.approval?.prompt ?? item.title}
        </p>
        {trailing}
      </div>
      <Textarea
        rows={2}
        value={text}
        aria-label={t('cloudBots.needs.answerLabel', 'Answer')}
        placeholder={t('cloudBots.needs.answerPlaceholder', 'Your answer')}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (isScreenSubmitShortcut(event)) {
            event.preventDefault()
            void send()
          }
        }}
      />
      <div className="flex justify-end">
        <Button type="submit" size="xs" disabled={sending || !text.trim()}>
          {t('cloudBots.needs.answer', 'Answer')}
        </Button>
      </div>
    </form>
  )
}

/** What GitHub still waits on, for a merge it refused, from the item's own publication. */
function mergeBlockersLine(item: NeedsYouItem, t: Translate): string | null {
  const blockers = item.publication?.mergeIntents?.[0]?.blockers ?? []
  return blockers.length
    ? t('cloudBots.needs.waitingOn', 'Waiting on {{blockers}}', {
        blockers: blockers.map((blocker) => cloudBotMergeBlockerCopy(blocker, t)).join(', ')
      })
    : null
}

function Item({
  item,
  handlers,
  botName,
  now,
  names
}: {
  item: NeedsYouItem
  handlers: CloudBotNeedsYouHandlers
  botName?: string
  now: number
  names: ReadonlyMap<string, string>
}): React.JSX.Element {
  const t = useTranslate()
  const locale = useIntlLocale()
  const context = [botName, formatUiRelativeTime(item.createdAt - now, locale)]
    .filter(Boolean)
    .join(' · ')
  const blockers = mergeBlockersLine(item, t)
  const group = cloudBotNeedsYouGroup(item.kind)
  const pending = handlers.pending ?? new Set<string>()
  const key = needsYouItemKey(item)
  const openRun =
    handlers.openRun && item.runId ? (
      <Button
        type="button"
        variant="ghost"
        size="xs"
        className="shrink-0"
        onClick={() => handlers.openRun!(item)}
      >
        {t('cloudBots.needs.openRun', 'Open run')}
      </Button>
    ) : null
  return (
    <li className="space-y-1.5 py-3">
      <span className="block truncate text-xs text-muted-foreground">{context}</span>
      {group === 'questions' ? (
        <QuestionItem item={item} handlers={handlers} trailing={openRun} />
      ) : (
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1 pt-0.5">
            <p className="text-sm">{needsYouTitle(item, names, t)}</p>
            {blockers ? <p className="text-xs text-muted-foreground">{blockers}</p> : null}
          </div>
          <div className="flex shrink-0 flex-wrap justify-end gap-1.5">
            {openRun}
            {item.actions.map((action) => {
              // A kept disk that's gone has no sandbox left to open.
              const label =
                action === 'open_saved_work' && !item.saved?.sandboxId
                  ? null
                  : actionLabel(action, t, item.kind)
              return label ? (
                <Button
                  key={action}
                  type="button"
                  variant={action === 'dismiss' ? 'ghost' : 'outline'}
                  size="xs"
                  disabled={pending.has(`${key}:${action}`)}
                  onClick={() => handlers.act(item, action)}
                >
                  {label}
                </Button>
              ) : null
            })}
            {group === 'reviews' && item.actions.includes('approve') ? (
              <Button type="button" size="xs" onClick={() => handlers.review(item)}>
                {t('cloudBots.needs.review', 'Review')}
              </Button>
            ) : null}
          </div>
        </div>
      )}
    </li>
  )
}

const GROUP_ORDER: CloudBotNeedsYouGroup[] = ['questions', 'reviews', 'fixes', 'info']

export function CloudBotNeedsYouList({
  items,
  handlers,
  botNames,
  now: pinnedNow,
  memberNames
}: {
  items: readonly NeedsYouItem[]
  handlers: CloudBotNeedsYouHandlers
  botNames?: ReadonlyMap<string, string>
  /** Fixtures pin the clock. */
  now?: number
  /** Fixtures pass names; otherwise the active team's roster. */
  memberNames?: ReadonlyMap<string, string>
}): React.JSX.Element {
  const t = useTranslate()
  const orgId = useAppStore((s) => s.orcaProfileAuthStatus?.cloud?.activeOrgId ?? null)
  const roster = useOrgRoster(memberNames ? null : orgId)
  const names =
    memberNames ??
    (roster.result?.status === 'ok'
      ? memberNamesById(roster.result.roster.members)
      : new Map<string, string>())
  const clock = useNow(60_000, pinnedNow === undefined)
  const now = pinnedNow ?? clock
  const heading: Record<CloudBotNeedsYouGroup, string> = {
    questions: t('cloudBots.needs.questions', 'Questions'),
    reviews: t('cloudBots.needs.reviews', 'Approvals'),
    fixes: t('cloudBots.needs.fixes', 'Needs a fix'),
    info: t('cloudBots.needs.info', 'Updates')
  }
  if (items.length === 0) {
    return (
      <p className="py-6 text-center text-sm text-muted-foreground">
        {t('cloudBots.needs.empty', 'Nothing needs you right now.')}
      </p>
    )
  }
  return (
    <div className="space-y-4">
      {GROUP_ORDER.map((group) => {
        const mine = items.filter((item) => cloudBotNeedsYouGroup(item.kind) === group)
        return mine.length ? (
          <section key={group} className="space-y-0.5">
            <h4 className="text-xs font-medium text-muted-foreground">{heading[group]}</h4>
            <ul className="divide-y divide-border">
              {mine.map((item) => (
                <Item
                  key={needsYouItemKey(item)}
                  item={item}
                  handlers={handlers}
                  botName={botNames?.get(item.botId)}
                  now={now}
                  names={names}
                />
              ))}
            </ul>
          </section>
        ) : null
      })}
    </div>
  )
}
