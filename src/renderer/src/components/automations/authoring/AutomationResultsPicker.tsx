import React from 'react'
import { CircleOff, CornerDownLeft, MessageCircle, MessageSquare } from 'lucide-react'
import { CONNECTOR_SOURCE_ICONS } from '@/components/native-chat/NativeChatConnectorAskerTag'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { useBotHostHas, useBotHostVerified } from '@/lib/bot-host-status'
import { BOT_CHAT_ID_PREFIX } from '#shared/bots/chats/bot-chat-row'
import { botResultsPlace } from '#shared/automation-bot-target'
import type { AutomationBotTarget } from '#shared/automations/automation-definition'
import {
  AUTOMATION_RESULT_APPS_RUNTIME_CAPABILITY,
  AUTOMATION_RESULT_PLACES_RUNTIME_CAPABILITY
} from '#shared/automations/automation-runtime-capabilities'
import type { Bot } from '#shared/bot-types'
import type { BotResultPlace } from '#shared/bots/connectors/bot-result-places'
import {
  botResultApps,
  CHAT_APP_SOURCES,
  CHAT_APPS,
  explicitRefSourceOf,
  isChatAppSource,
  type BotChatAppLinks,
  type ChatAppSource
} from '#shared/connectors/chat-app-registry'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import {
  isResultsLink,
  isSavedPlace,
  matchingPlaces,
  mayBeChannel,
  typedIssueKey
} from './automation-results-choices'
import { AutomationListPicker, type PickerRow, type PickerSection } from './AutomationListPicker'
import { botTargetError } from './automation-validation'
import { useBotResultPlaces } from './use-bot-result-places'

export type ResultsPickerBot = Pick<Bot, 'id' | 'name' | 'linear' | 'shareViewer'> &
  BotChatAppLinks & { hostId: ExecutionHostId }

const ICON = 'size-3.5'

function AppIcon({ app }: { app: keyof typeof CONNECTOR_SOURCE_ICONS }): React.JSX.Element {
  const Icon = CONNECTOR_SOURCE_ICONS[app]
  return <Icon className={ICON} />
}

/** Apps the bot is in more than one workspace of, whose rows say which. */
function appsInSeveral(places: readonly BotResultPlace[]): ReadonlySet<string> {
  const first = new Map<string, string>()
  const several = new Set<string>()
  for (const { app, workspace } of places) {
    if (workspace && (first.get(app) ?? workspace) !== workspace) {
      several.add(app)
    }
    first.set(app, first.get(app) ?? workspace ?? '')
  }
  return several
}

/** The places that are one row each, whatever chat apps the bot is in. */
function plainRows({
  target: { resultsTo, reportChatId },
  name,
  threadReady,
  linear,
  offersIssue,
  pick,
  askIssue,
  t
}: {
  target: AutomationBotTarget
  name: string
  threadReady: boolean
  linear: Pick<PickerRow, 'icon' | 'detail'>
  offersIssue: boolean
  pick: (next: AutomationBotTarget['resultsTo']) => void
  askIssue: () => void
  t: Translate
}): PickerRow[] {
  const plain: PickerRow[] = [
    {
      id: 'chat',
      icon: <MessageSquare className={ICON} />,
      title: t('automations.botTarget.chat', "{{name}}'s Chat", { name }),
      onPick: () => pick('chat')
    }
  ]
  if (reportChatId) {
    plain.unshift({
      id: 'report',
      icon: <MessageSquare className={ICON} />,
      title: BOT_CHAT_ID_PREFIX + reportChatId,
      onPick: () => {}
    })
  }
  if (threadReady || resultsTo === 'thread') {
    plain.push({
      id: 'thread',
      icon: <MessageCircle className={ICON} />,
      title: t('automations.botTarget.resultsToThread', "The event's thread"),
      onPick: () => pick('thread')
    })
  }
  // Saved with --results-to owner; offered only once saved.
  if (resultsTo === 'owner') {
    plain.push({
      id: 'owner',
      icon: <MessageSquare className={ICON} />,
      title: t('automations.results.ownerDm', 'Your DM'),
      onPick: () => {}
    })
  }
  if (typeof resultsTo === 'object' && 'linearIssue' in resultsTo) {
    plain.push({ ...linear, id: 'issue', title: botResultsPlace(resultsTo), onPick: () => {} })
  }
  if (offersIssue) {
    plain.push({
      id: 'ask-issue',
      icon: linear.icon,
      title: t('automations.results.linearIssueAsk', 'Linear issue…'),
      staysOpen: true,
      onPick: askIssue
    })
  }
  plain.push({
    id: 'none',
    icon: <CircleOff className={ICON} />,
    title: t('automations.botTarget.resultsToNone', 'Nowhere'),
    onPick: () => pick('none')
  })
  return plain.map((row) => ({ ...row, fixed: true }))
}

/** What the list says under its channels: why there are none, or not all. */
function channelNote({
  places,
  typed,
  name,
  mayType,
  found,
  t
}: {
  places: Places
  typed: string
  name: string
  mayType: boolean
  /** Something answers what is typed. */
  found: boolean
  t: Translate
}): string | null {
  if (!mayType) {
    return typed
      ? null
      : t(
          'automations.results.connectChatApp',
          'Connect {{name}} to a chat app to send results to a channel.',
          { name }
        )
  }
  if (places.loading) {
    return t('automations.results.loading', 'Loading channels…')
  }
  if (places.searching) {
    return t('automations.results.searching', 'Searching…')
  }
  if (places.typedOnly) {
    return typed ? null : t('automations.results.typeChannel', 'Type a channel, or paste a link.')
  }
  if (places.hasMore && !isResultsLink(typed)) {
    return t(
      'automations.results.more',
      'Not all channels are shown. Type a name or paste a link for the others.'
    )
  }
  if (found) {
    return null
  }
  return typed
    ? t('automations.results.noMatch', 'No channels match your search.')
    : places.failed || places.failedApps.length > 0
      ? null
      : t(
          'automations.results.noChannels',
          "{{name}} isn't in a channel or group yet. Add it to one in the chat app, then open this list again.",
          { name }
        )
}

/** Why the saved choice can't work now, or null. */
function choiceProblem(
  { resultsTo }: AutomationBotTarget,
  bot: ResultsPickerBot | null,
  {
    gone,
    verified,
    threadReady,
    threadReplies
  }: { gone: boolean; verified: boolean; threadReady: boolean; threadReplies: boolean },
  t: Translate
): string | null {
  const name = bot?.name ?? ''
  if (gone) {
    return t(
      'automations.results.gone',
      "{{name}} can't post in this channel anymore. Pick another one.",
      { name }
    )
  }
  if (typeof resultsTo === 'object' && 'linearIssue' in resultsTo && verified && !bot?.linear) {
    return t('automations.results.noLinear', "{{name}} isn't connected to Linear anymore.", {
      name
    })
  }
  if (resultsTo === 'thread' && !threadReady) {
    return threadReplies
      ? t(
          'automations.results.threadNeeds',
          'This works only when an event starts it, in a new conversation each time.'
        )
      : t('automations.results.threadNeedsCloud', "Orca Cloud doesn't support this yet.")
  }
  return null
}

type Places = ReturnType<typeof useBotResultPlaces>
type SavedChannel = Extract<AutomationBotTarget['resultsTo'], { channel: string }>
type SavedIssue = Extract<AutomationBotTarget['resultsTo'], { linearIssue: string }>
type PickPlace = (next: AutomationBotTarget['resultsTo']) => void

const refOf = (channel: SavedChannel | null): string => channel?.ref ?? channel?.channel ?? ''

/** The channels that fit what is typed, the saved one once and as saved, also when no list has it. */
function channelRows(places: Places, channel: SavedChannel | null, typed: string, pick: PickPlace) {
  const listed = places.listed ?? []
  const inList = new Set(listed.map(({ ref }) => ref))
  const all = [...listed, ...places.found.filter(({ ref }) => !inList.has(ref))]
  const savedRef = refOf(channel)
  const saved = channel && all.find(({ ref }) => isSavedPlace(ref, savedRef))
  const said = places.saved
  const several = appsInSeveral(all)
  const placeRow = (
    { ref, app, name: title, workspace }: BotResultPlace,
    isSaved: boolean
  ): PickerRow => ({
    id: `place:${ref}`,
    icon: <AppIcon app={app} />,
    title,
    detail: several.has(app) ? workspace : undefined,
    onPick: isSaved ? () => {} : () => pick({ channel: ref, ref, label: title })
  })
  const savedRow =
    channel &&
    placeRow(
      saved ?? {
        ref: savedRef,
        app: appOf(savedRef),
        name: (said && 'name' in said && said.name) || botResultsPlace(channel)
      },
      true
    )
  const matches = matchingPlaces(all, typed)
  const rowsOf = (joins: boolean) =>
    matches
      .filter((place) => Boolean(place.joins) === joins)
      .map((place) => placeRow(place, place === saved))
  return {
    savedRow,
    // Apps list only where the bot can post now, while a refusal may be from up to a minute ago.
    gone: !saved && said !== undefined && 'gone' in said,
    joined: [...(savedRow && !saved && !typed ? [savedRow] : []), ...rowsOf(false)],
    others: rowsOf(true)
  }
}

/** What the typed text itself can mean: a Linear issue, or a channel no list has. */
function typedRows({
  typed,
  asksIssue,
  linear,
  issue,
  mayType,
  pick,
  t
}: {
  typed: string
  asksIssue: boolean
  /** Null where no issue can be chosen. */
  linear: Pick<PickerRow, 'icon' | 'detail'> | null
  issue: SavedIssue | null
  mayType: boolean
  pick: PickPlace
  t: Translate
}): PickerRow[] {
  const rows: PickerRow[] = []
  const key = linear && typedIssueKey(typed, asksIssue)
  if (key) {
    // The saved issue has its row among the places. Saved as typed, since a link also says which workspace.
    const hasRow = !asksIssue && !isResultsLink(typed) && issue && key === botResultsPlace(issue)
    const onPick = (): void => pick({ linearIssue: typed, label: key })
    if (!hasRow) {
      rows.push({ ...linear, id: 'typed-issue', title: key, onPick })
    }
  }
  // Always there: a list may lack a place, and the bot's computer looks the words up at saving.
  if (!asksIssue && mayType && mayBeChannel(typed)) {
    rows.push({
      id: 'typed-channel',
      icon: <CornerDownLeft className={ICON} />,
      title: t('automations.results.useTyped', 'Use “{{place}}”', { place: typed }),
      onPick: () => pick({ channel: typed })
    })
  }
  return rows
}

function appsThatFailed(places: Places, apps: readonly ChatAppSource[]): readonly ChatAppSource[] {
  return places.failed
    ? apps
    : CHAT_APP_SOURCES.filter(
        (app) => places.failedApps.includes(app) || (app === 'slack' && places.searchFailed)
      )
}

/** Every place a bot automation's results can go, in one list. */
export function AutomationResultsPicker({
  attempted,
  target,
  bot,
  hasEventThread,
  threadReplies,
  onChange
}: {
  attempted?: boolean
  target: AutomationBotTarget
  /** Null: its computer lists no such bot now. */
  bot: ResultsPickerBot | null
  hasEventThread: boolean
  threadReplies: boolean
  onChange: (target: AutomationBotTarget) => void
}): React.JSX.Element {
  const t = useTranslate()
  const name = bot?.name ?? ''
  const hostId = bot?.hostId ?? LOCAL_EXECUTION_HOST_ID
  const { resultsTo } = target
  const [query, setQuery] = React.useState('')
  const [asksIssue, setAsksIssue] = React.useState(false)
  const typed = query.trim()
  const verified = useBotHostVerified(hostId) && bot !== null
  const anyApp = useBotHostHas(hostId, AUTOMATION_RESULT_APPS_RUNTIME_CAPABILITY)
  const hasList = useBotHostHas(hostId, AUTOMATION_RESULT_PLACES_RUNTIME_CAPABILITY)
  const apps = bot ? botResultApps(bot).filter((app) => anyApp || !verified || app === 'slack') : []
  const channel = typeof resultsTo === 'object' && 'channel' in resultsTo ? resultsTo : null
  const issue = typeof resultsTo === 'object' && 'linearIssue' in resultsTo ? resultsTo : null
  const places = useBotResultPlaces({
    botId: target.botId,
    hostId,
    // A shared bot's channels are its owner's to see.
    canList: hasList && verified && !bot?.shareViewer,
    saved: refOf(channel),
    // Only Slack has channels a bot can post in before it is in them.
    search:
      apps.includes('slack') && !asksIssue && !isResultsLink(typed) ? typed.replace(/^#/, '') : ''
  })
  const pick = (next: AutomationBotTarget['resultsTo']) =>
    onChange({ ...target, reportChatId: undefined, resultsTo: next })

  const threadReady = threadReplies && hasEventThread && target.runsIn === 'new'
  const linear = {
    icon: <AppIcon app="linear" />,
    detail: t('automations.botTarget.linearIssueLabel', 'Linear issue')
  }
  const offersIssue = Boolean(bot?.linear) || issue !== null
  const plain = plainRows({
    target,
    name,
    threadReady,
    linear,
    offersIssue,
    pick,
    askIssue: () => {
      setQuery('')
      setAsksIssue(true)
    },
    t
  })
  const { savedRow, gone, joined, others } = channelRows(places, channel, typed, pick)
  const mayType = channel !== null || !verified || apps.length > 0
  const typedText = typedRows({
    typed,
    asksIssue,
    linear: offersIssue ? linear : null,
    issue,
    mayType,
    pick,
    t
  })
  const first = plain.filter(({ title }) => title.toLowerCase().includes(typed.toLowerCase()))
  const note = channelNote({
    places,
    typed,
    name,
    mayType,
    found: joined.length + others.length + (typed ? first.length + typedText.length : 0) > 0,
    t
  })
  const sections: PickerSection[] = asksIssue
    ? [
        {
          key: 'issue',
          rows: typedText,
          note:
            typedText.length > 0
              ? null
              : t('automations.results.issueHelp', 'Type a key like ENG-123, or paste a link.')
        }
      ]
    : [
        { key: 'places', rows: first },
        {
          key: 'joined',
          heading: t('automations.results.channels', 'Channels'),
          rows: joined,
          note: others.length > 0 ? null : note
        },
        {
          key: 'others',
          heading: t('automations.results.joins', '{{name}} joins when it posts', { name }),
          rows: others,
          note: others.length > 0 ? note : null
        },
        { key: 'typed', rows: typedText }
      ]
  const failedApps = appsThatFailed(places, apps)

  const selectedId = target.reportChatId
    ? 'report'
    : savedRow
      ? savedRow.id
      : issue
        ? 'issue'
        : String(resultsTo)
  return (
    <AutomationListPicker
      label={t('automations.botTarget.resultsTo', 'Send results to')}
      chosen={savedRow ?? plain.find(({ id }) => id === selectedId)}
      selectedId={selectedId}
      sections={sections}
      search={{
        value: query,
        placeholder: asksIssue
          ? t('automations.results.issueSearch', 'Issue key or link')
          : t('automations.results.search', 'Search or paste a link'),
        onChange: setQuery
      }}
      waiting={!asksIssue && !isResultsLink(typed) && (places.loading || places.searching)}
      failure={
        asksIssue || places.loading || failedApps.length === 0
          ? null
          : t('automations.results.failed', "Couldn't load the channels from {{app}}", {
              app: failedApps.map((app) => CHAT_APPS[app].label).join(', ')
            })
      }
      onRetry={places.load}
      onOpen={() => {
        setAsksIssue(false)
        places.load()
      }}
      error={
        choiceProblem(target, bot, { gone, verified, threadReady, threadReplies }, t) ??
        (attempted ? botTargetError(target) : null)
      }
    />
  )
}

function appOf(place: string): ChatAppSource {
  const source = /^feishu:/i.test(place) ? 'lark' : explicitRefSourceOf(place)
  return source && isChatAppSource(source) ? source : 'slack'
}
