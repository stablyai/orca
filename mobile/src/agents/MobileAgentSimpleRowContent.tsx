import type { ReactElement } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react-native'
import { Platform, Pressable, Text, View, type StyleProp, type ViewStyle } from 'react-native'
import { isRestartContinuationMessage } from '#shared/agent-session/lifecycle/stopping/agent-session-restart-continuation'
import { chatPaneKey } from '#shared/agent-session/view/chat-pane-address'
import { getAgentRowPrimaryText } from '#shared/agent-status/presentation/agent-row-primary-text'
import { BOT_HOME_NAME } from '#shared/bots/chats/bot-home-of'
import { MobileBotAvatar } from '../bots/avatars/MobileBotAvatar'
import { mobileBotAvatarSource } from '../bots/host-bot-row-facts'
import { hostBotsKey } from '../bots/core/host-bots-read'
import { MobileAgentIcon } from '../components/icons/MobileAgentIcon'
import { mobileAgentHostKey } from './mobile-agent-host-context'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { MobileForkMarkedName } from '../session/fork/MobileForkMarkedName'
import { spacing, type } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { RowPullRequest } from '../worktree/row-presentation/RowPullRequest'
import type { AgentListSection } from './agent-list-model'
import { agentRowShownAt, rowNeedsYou, type AgentListRow } from './agent-list-rows'
import { useSnoozeTime } from './threads/use-snooze-time'
import { agentRowGlyph } from './agent-row-glyph'
import { agentRowSlotWord, type AgentRowSlot } from './agent-row-slot'
import { useAgentAge } from './presentation/AgentRelativeTime'
import { markdownPreviewLine } from '../components/markdown/parsing/markdown-preview-line'

/** A Simple session row's text: the name with the agent's mark, then where and when, then its workers. */
export function MobileAgentSimpleRowContent(props: {
  row: AgentListRow
  footer: AgentListSection['footer']
  /** Undefined when the row has no workers to show. */
  workersOpen?: boolean
  onToggleWorkers: () => void
  /** The row's computer when the list names computers; a bot with no request shows it. */
  computer: string | null
  feedLead?: FeedRowLead
  /** A Threads row's right-hand slot; without one the row shows its age and no pull request, as Feed's do. */
  slot?: AgentRowSlot
  /** A Threads row goes by its own title, over this: its project and host. */
  origin?: string
  /** Inline ask/approval preview for Needs-you Threads rows. */
  askPreview?: string
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const { row } = props
  const count = row.workers.length
  const workers =
    props.workersOpen === undefined
      ? null
      : {
          label:
            count === 1
              ? t('agents.list.workers_one', '{{count}} worker', { count })
              : t('agents.list.workers_other', '{{count}} workers', { count }),
          open: props.workersOpen,
          onToggle: props.onToggleWorkers
        }
  const { agent } = row.entry
  // The age or word keeps to the right edge, which scans for recency.
  const slot =
    props.slot === 'working' || row.timeAt <= 0 ? null : (
      <SimpleRowSlot row={row} slot={props.slot} />
    )
  const lines = rowLines(props)
  const where = lines.detail || lines.place
  const mark = row.entry.bot ? (
    <MobileBotAvatar
      avatar={mobileBotAvatarSource(
        row.entry.bot,
        hostBotsKey(row.hostId, row.entry.executionHost?.id)
      )}
      size={16}
    />
  ) : agent.agentType ? (
    <View style={styles.toned}>
      <MobileAgentIcon
        agentId={agent.agentType}
        hostId={mobileAgentHostKey(row.hostId, row.entry.executionHost?.id)}
        size={14}
      />
    </View>
  ) : null
  const needYouCount = workers ? row.workers.filter(rowNeedsYou).length : 0
  const needYou =
    needYouCount === 0
      ? null
      : needYouCount === 1
        ? t('agents.sections.needYouCount_one', '{{count}} needs you', { count: 1 })
        : t('agents.sections.needYouCount_other', '{{count}} need you', { count: needYouCount })
  const pullRequest = props.slot && row.depth === 0 ? row.entry.pullRequest : undefined
  const tone = titleTone(row, props.slot)
  const name = (
    <Text
      style={[
        styles.title,
        pullRequest ? styles.titleBeforePr : styles.titleAlone,
        tone && styles[tone]
      ]}
      numberOfLines={1}
    >
      {row.forked && lines.chatTitle ? <MobileForkMarkedName name={lines.title} /> : lines.title}
    </Text>
  )
  const title = pullRequest ? (
    <View style={styles.named}>
      {name}
      <View style={row.place === 'done' && styles.donePr}>
        <RowPullRequest {...pullRequest} />
      </View>
    </View>
  ) : (
    name
  )
  const { first, second } = rowEnds(props.slot, slot, mark, styles.end)
  // Keep the text parent mounted on Android when a reconnect clears stale opacity (RN #60018).
  // Nothing to say under the name: it sits in the middle, the mark and age stacked beside it.
  if (!where && !workers) {
    return (
      <View
        collapsable={Platform.OS !== 'android'}
        style={[styles.text, styles.lone, row.stale && styles.stale]}
      >
        {title}
        <View style={styles.side}>
          {first}
          {second}
        </View>
      </View>
    )
  }
  return (
    <View collapsable={Platform.OS !== 'android'} style={[styles.text, row.stale && styles.stale]}>
      <View style={styles.titleLine}>
        {title}
        {first}
      </View>
      {where || second ? (
        <View style={[styles.whereLine, props.slot && styles.whereLineMarked]}>
          {lines.detail ? (
            <Text style={[styles.where, styles.whereCapped]} numberOfLines={1}>
              {lines.detail}
            </Text>
          ) : null}
          {lines.place ? (
            <Text style={styles.where} numberOfLines={1}>
              {/* One line trims a plain leading space on the page. */}
              {lines.detail ? `\u00A0· ${lines.place}` : lines.place}
            </Text>
          ) : null}
          {second}
        </View>
      ) : null}
      {workers ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: workers.open }}
          hitSlop={WORKERS_HIT_SLOP}
          onPress={(event) => {
            event.stopPropagation()
            workers.onToggle()
          }}
          style={({ pressed }) => [styles.workers, pressed && styles.workersPressed]}
        >
          <Text style={styles.workersText} numberOfLines={1}>
            {workers.label}
            {needYou ? (
              <>
                {' · '}
                <Text style={styles.needYou}>{needYou}</Text>
              </>
            ) : null}
          </Text>
          {workers.open ? (
            <ChevronDown size={13} color={colors.textMuted} />
          ) : (
            <ChevronRight size={13} color={colors.textMuted} />
          )}
        </Pressable>
      ) : null}
    </View>
  )
}

function rowLines(props: Parameters<typeof MobileAgentSimpleRowContent>[0]): SimpleSessionLines {
  const { row, origin, askPreview } = props
  if (origin === undefined) {
    const base = simpleSessionLines(row, props.footer, props.computer, props.feedLead)
    if (!askPreview) {
      return base
    }
    return {
      ...base,
      detail: [base.detail, askPreview].filter(Boolean).join(' · ') || null
    }
  }
  const detail = [origin, askPreview].filter(Boolean).join(' · ')
  return {
    title: markdownPreviewLine(row.title) || row.title,
    chatTitle: true,
    detail: detail || null,
    place: null
  }
}

/** News and what waits on the user stand out; what still runs or failed is plain; on Threads one already read,
 *  or put aside, steps back. */
function titleTone(
  row: AgentListRow,
  slot: AgentRowSlot | undefined
): 'titleUnread' | 'titleAside' | null {
  if (row.place !== 'open') {
    return 'titleAside'
  }
  if (row.unread === true || rowNeedsYou(row) || slot === 'woke') {
    return 'titleUnread'
  }
  return slot && agentRowGlyph(row, true, slot) === 'inactive' ? 'titleAside' : null
}

/** What ends each line. On Threads the first says what is up, so its time or word stands there, over the
 *  agent. The time a snooze ends would cut the title short, so it goes below. */
function rowEnds(
  kind: AgentRowSlot | undefined,
  slot: ReactElement | null,
  mark: ReactElement | null,
  style: StyleProp<ViewStyle>
): { first: ReactElement | null; second: ReactElement | null } {
  if (kind === undefined) {
    return { first: mark, second: slot }
  }
  const below = kind === 'until'
  return {
    first: below ? null : slot,
    second: (
      <View style={style}>
        {below ? slot : null}
        {mark}
      </View>
    )
  }
}

/** One word, when a snooze ends, or how long ago; Feed's rows always say how long ago. */
function SimpleRowSlot({ row, slot }: { row: AgentListRow; slot?: AgentRowSlot }) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const word = slot ? agentRowSlotWord(slot, t, colors) : null
  const until = useSnoozeTime(slot === 'until' ? row.thread?.until : undefined)
  const age = useAgentAge(word || until ? 0 : slot ? agentRowShownAt(row) : row.timeAt)
  return word ? (
    <Text style={[styles.age, styles.word, { color: word.color }]}>{word.text}</Text>
  ) : (
    <Text style={[styles.age, until ? styles.until : null]}>{until || age}</Text>
  )
}

const WORKERS_HIT_SLOP = { top: 6, bottom: 8, left: 0, right: 24 } as const

const stylesSheet = themedStyleSheet((colors) => ({
  text: {
    flex: 1,
    minWidth: 0,
    paddingTop: 9,
    paddingBottom: 11,
    paddingRight: spacing.lg,
    gap: 1
  },
  stale: { opacity: 0.45 },
  toned: { opacity: 0.55 },
  titleLine: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 21 },
  title: {
    ...type.rowTitle,
    minWidth: 0,
    fontWeight: '400',
    color: colors.textPrimary
  },
  titleUnread: { fontWeight: '500' },
  titleAside: { color: colors.textSecondary },
  // The number follows the name, which gives way to it.
  named: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingRight: spacing.md
  },
  titleAlone: { flex: 1 },
  titleBeforePr: { flexShrink: 1 },
  lone: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  side: { alignItems: 'flex-end', gap: 1 },
  whereLine: { flexDirection: 'row', alignItems: 'baseline', minWidth: 0 },
  whereLineMarked: { alignItems: 'center' },
  end: {
    marginLeft: 'auto',
    paddingLeft: spacing.sm,
    flexShrink: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm
  },
  where: { ...type.rowSubtitle, flexShrink: 1, minWidth: 0, color: colors.textMuted },
  // A chat or request stops well short of the age, so long ones don't run the width of the row.
  whereCapped: { maxWidth: '80%' },
  age: {
    ...type.meta,
    marginLeft: 'auto',
    paddingLeft: spacing.sm,
    flexShrink: 0,
    color: colors.textMuted
  },
  word: { fontWeight: '500' },
  until: { color: colors.textSecondary },
  donePr: { flexShrink: 0, opacity: 0.7 },
  workers: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 4,
    marginTop: 2
  },
  workersPressed: { opacity: 0.6 },
  workersText: { ...type.rowSubtitle, flexShrink: 1, color: colors.textMuted },
  needYou: { color: colors.agentQuestionText }
}))

/** 'chat' when another shown row has the same workspace, whose name then tells neither apart. */
export type FeedRowLead = 'workspace' | 'chat'

type SimpleSessionLines = {
  title: string
  /** The title is the chat's own (a bot's, a worker's, or a row grouped under its workspace). */
  chatTitle: boolean
  /** The chat or request under the title, capped so where and when stay visible. */
  detail: string | null
  /** Where it runs: its relay host, and its computer when the list names computers. */
  place: string | null
}

/** A Simple session row leads with the workspace, the name its owner gave the work, and puts the chat
 *  (its name, else the first message) under it; Feed (`feedLead`) puts its project there instead. A
 *  bot's Home leads with the bot's name, its other chats with their title, over the last request; a
 *  worker, and a row whose section already names its workspace, keep the chat's title. With neither
 *  detail nor place the row is one line, its name centred. */
export function simpleSessionLines(
  row: AgentListRow,
  footer: AgentListSection['footer'],
  computer: string | null,
  feedLead?: FeedRowLead
): SimpleSessionLines {
  const at = [row.entry.executionHost?.label, computer].filter(Boolean).join(' · ') || null
  // Beside a chat's name or message the computer only crowds it; the list's filter picks one.
  const placeBy = (detail: string | null) => (feedLead || !detail ? at : null)
  if (row.entry.bot) {
    const { agent, bot } = row.entry
    const detail =
      botLatestRequestLine(agent) || agent.lastAssistantMessage?.trim().split('\n')[0] || null
    // Every bot's Home is named alike, so only the bot's name tells them apart. A side chat can be named Home too.
    const namesBot =
      footer === 'workspace' &&
      row.title === BOT_HOME_NAME &&
      bot.chatSessionId !== null &&
      agent.paneKey === chatPaneKey(bot.chatSessionId)
    return {
      title: namesBot ? bot.name : row.title,
      chatTitle: !namesBot,
      detail: detail && markdownPreviewLine(detail),
      place: placeBy(detail)
    }
  }
  const workspace = row.entry.workspaceName.trim()
  if (footer === 'workspace' && row.depth === 0 && workspace) {
    const chat = row.title === workspace ? null : row.title
    if (feedLead === 'chat' && chat) {
      const detail = [workspace, row.entry.repo].filter(Boolean).join(' · ')
      return { title: chat, chatTitle: true, detail, place: at }
    }
    const detail = (feedLead ? row.entry.repo : chat) || null
    return {
      title: workspace,
      chatTitle: feedLead === 'chat',
      detail: detail && markdownPreviewLine(detail),
      place: placeBy(detail)
    }
  }
  return { title: row.title, chatTitle: true, detail: null, place: at }
}

// A person's request names them when the host knows who ("Ana · …"); an automation's run names the
// automation, not its prompt. Null from the host: only Orca has written. Older hosts send no field.
function botLatestRequestLine(agent: AgentListRow['entry']['agent']): string {
  const request = agent.botLatestRequest
  if (request === undefined) {
    if (isRestartContinuationMessage(agent.prompt.trim())) {
      return ''
    }
    return oneLine(getAgentRowPrimaryText({ prompt: agent.prompt }))
  }
  if (request === null) {
    return ''
  }
  return request.from === 'automation'
    ? request.name
    : [request.name, oneLine(request.text)].filter(Boolean).join(' · ')
}

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim()
