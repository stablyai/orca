// The rows of a bot's Needs you group: Orca's asks (approvals, then the rest, in botNow's order), then
// the items the bot set to Needs you. Five rows, then Show N more or Show fewer; approvals never fold.
// Rows leave as soon as their need clears where Orca reads it, and only focus that leaves with a row moves.
import { memo, useContext, useLayoutEffect, useMemo, useState } from 'react'
import { Collapse } from '@/components/ui/collapse'
import { botMemberReason } from '@/lib/workspace/ownership/bot-member-limit'
import { useTranslate } from '@/i18n/use-translate'
import { openBotHomeTab } from '@/lib/bot-catalog'
import { reviewAccessRequest } from '@/lib/bot-access-requests'
import { WorktreeHostContextBadge } from '@/components/sidebar/workspace-card/host/WorktreeHostContextBadge'
import { accessRequestPerson } from '#shared/bots/access/bot-access-request'
import type { Bot } from '#shared/bot-types'
import type { BotItem } from '#shared/bots/items/bot-items'
import type { BotSessionActivityRow } from '#shared/bots/work/bot-activity-model'
import { CONNECTOR_SOURCE_NAMES } from '#shared/connectors/external-conversation-link'
import { manageConnectors } from '../connectors/bot-connector-descriptions'
import { openBotAutomation } from '../automations/bot-automation-open'
import { botWorkerRowOpener } from '../work/bot-worker-open'
import { botActivityRowTitle } from '../work/bot-activity-row-title'
import { botConnectorTitleText } from '../connectors/bot-connector-titles'
import { openBotSession } from '../chats/bot-session-open'
import { useBotHostLabel } from '../hosts/use-bot-host-label'
import type { BotNeedView } from './use-bot-now'
import { NEEDS_YOU_CAP, needsYouFold } from '#shared/bots/needs-you/needs-you-fold'
import { useApprovalReports } from './use-approval-reports'
import { NeedsYouRowCommit, useNeedsYouFocus, useNeedsYouRefocus } from './use-needs-you-focus'
import { WishNeedRow } from '../wishes/BotWishNeedRow'
import { NeedRow, NeedRowBot, NeedRowPlace, StoppedForSignInRow } from './BotNeedRow'
import type { StoppedForSignIn } from './BotNeedRow'
import { PairedAskNeedRow } from './BotPairedAskNeedRow'
import { permissionNeedText, SessionNeedRow, type ReportApproval } from './BotSessionNeedRow'
import { useConnectorNeed } from '../connectors/bot-connector-need'
import type { BotConnectorEntry } from '../connectors/bot-connector-entries'
import { BotGroupFacePicturesContext, BotItemFaceFolded } from '../groups/bot-group-face-pictures'
import { botItemGroupName } from '#shared/bots/items/bot-item-status-name'

/** Orca's asks as the group lists them, beside the items. */
export type BotNeedsYouAsks = {
  /** What needs the owner, as `botNow` reads it and the filter keeps. */
  needs: readonly BotNeedView[]
  /** Runs a sign-in stopped: listed after the asks as context, never counted. */
  stoppedForSignIn: readonly StoppedForSignIn[]
  /** The item a worker's Dispatch is linked to, whose title its ask takes. */
  itemOf: (dispatchId: string) => BotItem | null
  /** Outside source label for an ask in a group's Everything view; null for this group's own asks. */
  placeOf?: ((need: BotNeedView) => string | null) | null
  /** Source label for stopped-for-sign-in rows under a group's Everything view. */
  stoppedPlace?: string | null
}

/** A worker's terminal or a terminal run asks in its own pane. */
const paneOpener = (row: BotSessionActivityRow, bot: Bot): (() => void) | null =>
  row.kind === 'worker'
    ? botWorkerRowOpener(row, bot)
    : row.kind === 'run'
      ? () => openBotAutomation(bot.hostId, row.automationId, row.runId)
      : null

function SessionRowNeed({
  bot,
  needKey,
  row,
  itemOf,
  onApproval
}: {
  bot: Bot
  needKey: string
  row: BotSessionActivityRow
  itemOf: BotNeedsYouAsks['itemOf']
  onApproval: ReportApproval
}): React.JSX.Element {
  const t = useTranslate()
  const title = botActivityRowTitle(row)
  const sessionId = row.kind === 'worker' ? null : row.sessionId
  const hostLabel = useBotHostLabel(row.kind === 'worker' ? (row.hostId ?? 'local') : 'local')
  if (sessionId) {
    return (
      <SessionNeedRow
        bot={bot}
        needKey={needKey}
        title={title}
        sessionId={sessionId}
        onOpen={() => openBotSession(bot, sessionId)}
        onApproval={onApproval}
      />
    )
  }
  const open = paneOpener(row, bot)
  // An item's worker asks under the item's title, its own name first so two of them read apart.
  const item = row.kind === 'worker' && row.dispatchId ? itemOf(row.dispatchId) : null
  const tool = row.kind === 'worker' ? (row.tool ?? null) : null
  const asks =
    row.dot === 'permission'
      ? permissionNeedText(t, tool?.name ?? null)
      : t('bots.needs.waiting', 'Waiting for you')
  return (
    <NeedRow
      kind={row.dot === 'permission' ? 'approval' : 'question'}
      title={item?.title ?? title}
      worker={item ? title : null}
      number={item?.number ?? null}
      host={hostLabel ? <WorktreeHostContextBadge label={hostLabel} /> : null}
      detail={
        // A Member can't open it anywhere.
        open || botMemberReason(bot)
          ? asks
          : t('bots.needs.whereItRuns', '{{need}} · open it where it runs', { need: asks })
      }
      code={tool?.input ?? null}
      action={open ? { label: t('bots.needs.open', 'Open'), onOpen: open } : null}
    />
  )
}

function ConnectorNeedRow({
  bot,
  connector
}: {
  bot: Bot
  connector: BotConnectorEntry
}): React.JSX.Element {
  const t = useTranslate()
  const name = botConnectorTitleText(connector.title)
  const status = useConnectorNeed(bot, connector)
  return (
    <NeedRow
      kind="sign-in"
      title={name}
      detail={status}
      status={status}
      action={{
        label: t('bots.needs.fixConnector', 'Open {{name}}', { name }),
        onOpen: () => manageConnectors(bot, connector.key),
        named: true
      }}
    />
  )
}

const NeedItem = memo(function NeedItem({
  bot,
  need,
  itemOf,
  onApproval
}: {
  bot: Bot
  need: BotNeedView
  itemOf: BotNeedsYouAsks['itemOf']
  onApproval: ReportApproval
}): React.JSX.Element {
  const t = useTranslate()
  switch (need.kind) {
    case 'chat': {
      const title = t('bots.needs.chat', 'Your chat with {{name}}', { name: bot.name })
      const onOpen = (): void => void openBotHomeTab(bot)
      return bot.chatSessionId ? (
        <SessionNeedRow
          bot={bot}
          needKey={need.key}
          title={title}
          sessionId={bot.chatSessionId}
          onOpen={onOpen}
          onApproval={onApproval}
        />
      ) : (
        <NeedRow
          kind="question"
          title={title}
          detail={t('bots.needs.waiting', 'Waiting for you')}
          action={{ label: t('bots.needs.open', 'Open'), onOpen }}
        />
      )
    }
    case 'side-chat':
      return (
        <SessionNeedRow
          bot={bot}
          needKey={need.key}
          title={need.title || t('bots.chats.untitled', 'New chat')}
          sessionId={need.sessionId}
          onOpen={() => openBotSession(bot, need.sessionId)}
          onApproval={onApproval}
        />
      )
    case 'session':
      return (
        <SessionRowNeed
          bot={bot}
          needKey={need.key}
          row={need.row}
          itemOf={itemOf}
          onApproval={onApproval}
        />
      )
    case 'connector':
      return <ConnectorNeedRow bot={bot} connector={need.connector} />
    case 'access': {
      const { request } = need
      return (
        <NeedRow
          kind="access"
          title={t('bots.needs.access', '{{person}} asked for access', {
            person: accessRequestPerson(request)
          })}
          detail={[CONNECTOR_SOURCE_NAMES[request.source], request.workspaceName]
            .filter(Boolean)
            .join(' · ')}
          action={{
            label: t('bots.accessRequest.review', 'Review'),
            onOpen: () => reviewAccessRequest(request)
          }}
        />
      )
    }
    case 'wish':
      return <WishNeedRow bot={bot} wish={need.wish} />
    case 'paired-ask':
      return <PairedAskNeedRow bot={bot} card={need.card} />
  }
})

/** A group member's ask: its rows show the member's face. */
function MemberNeedItem(
  props: React.ComponentProps<typeof NeedItem> & { place: string | null }
): React.JSX.Element {
  return (
    <NeedRowBot.Provider value={props.bot}>
      <NeedRowPlace.Provider value={props.place}>
        <NeedItem {...props} />
      </NeedRowPlace.Provider>
    </NeedRowBot.Provider>
  )
}

type GroupRow =
  | { key: string; approval: boolean; need: BotNeedView }
  | { key: string; approval: false; stopped: StoppedForSignIn }
  | { key: string; approval: false; item: BotItem }

/** A worker's own dot says it waits on a permission; a chat's prompt says so once read; a paired
 *  server's card always asks for one. */
const knownApproval = (need: BotNeedView): boolean =>
  need.kind === 'paired-ask' ||
  (need.kind === 'session' && need.row.kind === 'worker' && need.row.dot === 'permission')
const itemKey = (item: BotItem): string => `item:${item.uid}`
const NO_ITEMS: readonly BotItem[] = []

export function BotNeedsYouSection({
  bot,
  asks,
  items = NO_ITEMS,
  renderItem,
  revealUid = null,
  offline = false,
  expansion,
  focusFallback,
  backRow = null,
  onShownItems
}: {
  /** The asks' bot, or in a group's merged list each ask's own, whose face its row then shows. */
  bot: Bot | ((need: BotNeedView) => Bot)
  asks: BotNeedsYouAsks
  /** The items in Needs you, after the asks, in their group's order. */
  items?: readonly BotItem[]
  renderItem?: (item: BotItem) => React.ReactNode
  /** The item Back returns to: shown even past the cap. */
  revealUid?: string | null
  /** The host is offline: the panel's controls are off, the footer too, so every row shows. */
  offline?: boolean
  /** Controlled expansion state so a parent can keep it across unmounts (e.g. active search). */
  expansion?: { open: boolean; onOpenChange: (open: boolean) => void }
  /** Takes focus when the focused row leaves and no other row has a control. */
  focusFallback?: React.RefObject<HTMLElement | null>
  /** Back's item row, focused as it mounts. */
  backRow?: { uid: string; ref: (node: HTMLElement | null) => void } | null
  /** Told the items whose rows show; none once this unmounts. */
  onShownItems?: (items: readonly BotItem[]) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const { needs, stoppedForSignIn, itemOf, placeOf, stoppedPlace = null } = asks
  const [uncontrolledExpanded, setUncontrolledExpanded] = useState(() => {
    const at = revealUid ? items.findIndex((item) => item.uid === revealUid) : -1
    return at >= 0 && needs.length + stoppedForSignIn.length + at >= NEEDS_YOU_CAP
  })
  const expanded = expansion ? expansion.open : uncontrolledExpanded
  const setExpanded = expansion?.onOpenChange ?? setUncontrolledExpanded
  const { approvals, report: onApproval } = useApprovalReports()
  const rows = useMemo<GroupRow[]>(
    () => [
      ...needs.map((need) => ({
        key: need.key,
        approval: approvals.has(need.key) || knownApproval(need),
        need
      })),
      ...stoppedForSignIn.map((s) => ({
        key: `stopped:${s.key}`,
        approval: false as const,
        stopped: s
      })),
      ...items.map((item) => ({ key: itemKey(item), approval: false as const, item }))
    ],
    [needs, stoppedForSignIn, items, approvals]
  )
  const focus = useNeedsYouFocus()
  const { cardRef, onFocus, onBlur } = focus
  // Only a group panel's row faces read whether their row is folded.
  const faces = useContext(BotGroupFacePicturesContext) !== null
  const fold = needsYouFold(rows, { expanded, focusedKey: focus.focusedKey, showAll: offline })
  const rowKeys = fold.ordered.map((r) => r.key)
  const rowCommitted = useNeedsYouRefocus(focus, rowKeys, focusFallback)
  const resetExpanded = !fold.folds && expanded && !offline
  // Too few rows to fold (including approval-adjusted cap): when they grow back, start folded again.
  useLayoutEffect(() => {
    if (resetExpanded) {
      setExpanded(false)
    }
  }, [resetExpanded, setExpanded])
  const shown = new Set(fold.visible)
  useLayoutEffect(() => {
    onShownItems?.(items.filter((item) => shown.has(itemKey(item))))
    return () => onShownItems?.([])
  })
  if (rows.length === 0) {
    return null
  }
  return (
    <div ref={cardRef} className="flex flex-col gap-0.5" onFocus={onFocus} onBlur={onBlur}>
      <NeedsYouRowCommit value={rowCommitted}>
        <div
          role="list"
          aria-label={botItemGroupName('needs_you', t)}
          className="-mb-0.5 flex flex-col"
        >
          {fold.ordered.map((row) => {
            const folded = !shown.has(row.key)
            const isBackRow = 'item' in row && row.item.uid === backRow?.uid
            // Folded asks stay mounted so a chat turning into an approval still sorts first.
            const keepRowMounted = 'need' in row || isBackRow
            const body =
              'need' in row ? (
                typeof bot === 'function' ? (
                  <MemberNeedItem
                    bot={bot(row.need)}
                    need={row.need}
                    itemOf={itemOf}
                    onApproval={onApproval}
                    place={placeOf?.(row.need) ?? null}
                  />
                ) : (
                  <NeedItem bot={bot} need={row.need} itemOf={itemOf} onApproval={onApproval} />
                )
              ) : 'stopped' in row ? (
                <NeedRowPlace.Provider value={stoppedPlace}>
                  <StoppedForSignInRow row={row.stopped} />
                </NeedRowPlace.Provider>
              ) : (
                renderItem?.(row.item)
              )
            return (
              <Collapse key={row.key} open={!folded} keepMounted={keepRowMounted}>
                <div
                  data-need-key={folded ? undefined : row.key}
                  ref={isBackRow ? backRow?.ref : undefined}
                  className="pb-0.5"
                >
                  {faces ? (
                    <BotItemFaceFolded.Provider value={folded}>{body}</BotItemFaceFolded.Provider>
                  ) : (
                    body
                  )}
                </div>
              </Collapse>
            )
          })}
        </div>
      </NeedsYouRowCommit>
      {fold.hidden > 0 || (expanded && fold.folds) ? (
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
          className="self-start py-0.5 pl-8 pr-2 text-xs text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          {expanded
            ? t('bots.items.group.showFewer', 'Show fewer')
            : t('bots.items.group.showMore', 'Show {{count}} more', { count: fold.hidden })}
        </button>
      ) : null}
    </div>
  )
}
