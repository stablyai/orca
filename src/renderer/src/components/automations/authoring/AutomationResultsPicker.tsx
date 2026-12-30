import React from 'react'
import { CircleOff, CornerDownLeft, MessageCircle, MessageSquare } from 'lucide-react'
import { CONNECTOR_SOURCE_ICONS } from '@/components/native-chat/NativeChatConnectorAskerTag'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { useBotHostHas } from '@/lib/bot-host-status'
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
  CHAT_APPS,
  explicitRefSourceOf,
  isChatAppSource,
  type BotChatAppLinks
} from '#shared/connectors/chat-app-registry'
import { parseLinearIssueInput } from '#shared/linear/links'
import { filterWorkspaceComboboxOptions } from './automation-picker-search'
import { AutomationListPicker, type PickerRow, type PickerSection } from './AutomationListPicker'
import { botTargetError } from './automation-validation'
import { useBotResultPlaces } from './use-bot-result-places'

export type ResultsPickerBot = Pick<Bot, 'id' | 'name' | 'linear' | 'hostId'> & BotChatAppLinks

const ICON = 'size-3.5'
const LINK = /^https?:\/\//i

function AppIcon({ app }: { app: keyof typeof CONNECTOR_SOURCE_ICONS }): React.JSX.Element {
  const Icon = CONNECTOR_SOURCE_ICONS[app]
  return <Icon className={ICON} />
}

/** The channels that fit what is typed: a link's own, else by name. */
function matchingPlaces(places: readonly BotResultPlace[], typed: string) {
  if (LINK.test(typed)) {
    const ids = typed.split(/[/?#]/)
    return places.filter(({ ref }) => ids.includes(ref.split(':').at(-1) ?? ''))
  }
  // Its # would rank "#harbor-releases" above "#releases" for "rele".
  const named = places.map((place) => ({
    place,
    displayName: place.name.replace(/^#/, ''),
    project: place.workspace
  }))
  return filterWorkspaceComboboxOptions(named, typed.replace(/^#/, '')).map(({ place }) => place)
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
  target: { resultsTo },
  bot,
  threadReady,
  linear,
  pick,
  askIssue,
  t
}: {
  target: AutomationBotTarget
  bot: ResultsPickerBot
  threadReady: boolean
  linear: Pick<PickerRow, 'icon' | 'detail'>
  pick: (next: AutomationBotTarget['resultsTo']) => void
  askIssue: () => void
  t: Translate
}): PickerRow[] {
  const plain: PickerRow[] = [
    {
      id: 'chat',
      icon: <MessageSquare className={ICON} />,
      title: t('automations.botTarget.chat', "{{name}}'s Chat", { name: bot.name }),
      onPick: () => pick('chat')
    }
  ]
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
  if (bot.linear) {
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
  return plain
}

/** What the list says under its channels: why there are none, or not all. */
function channelNote({
  places,
  typed,
  name,
  hasApps,
  found,
  t
}: {
  places: ReturnType<typeof useBotResultPlaces>
  typed: string
  name: string
  hasApps: boolean
  /** Something answers what is typed. */
  found: boolean
  t: Translate
}): string | null {
  if (!hasApps) {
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
  if (places.hasMore && !LINK.test(typed)) {
    return t('automations.results.more', 'Not all channels are shown. Paste a link for the others.')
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
  bot: ResultsPickerBot,
  {
    gone,
    threadReady,
    threadReplies
  }: { gone: boolean; threadReady: boolean; threadReplies: boolean },
  t: Translate
): string | null {
  const { name } = bot
  if (gone) {
    return t(
      'automations.results.gone',
      "{{name}} can't post in this channel any more. Pick another one.",
      { name }
    )
  }
  if (typeof resultsTo === 'object' && 'linearIssue' in resultsTo && !bot.linear) {
    return t('automations.results.noLinear', "{{name}} isn't connected to Linear any more.", {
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
  bot: ResultsPickerBot
  hasEventThread: boolean
  threadReplies: boolean
  onChange: (target: AutomationBotTarget) => void
}): React.JSX.Element {
  const t = useTranslate()
  const { name } = bot
  const { resultsTo } = target
  const [query, setQuery] = React.useState('')
  const [asksIssue, setAsksIssue] = React.useState(false)
  const typed = query.trim()
  const anyApp = useBotHostHas(bot.hostId, AUTOMATION_RESULT_APPS_RUNTIME_CAPABILITY)
  const canList = useBotHostHas(bot.hostId, AUTOMATION_RESULT_PLACES_RUNTIME_CAPABILITY)
  const apps = botResultApps(bot).filter((app) => anyApp || app === 'slack')
  const channel = typeof resultsTo === 'object' && 'channel' in resultsTo ? resultsTo : null
  const issue = typeof resultsTo === 'object' && 'linearIssue' in resultsTo ? resultsTo : null
  const savedRef = channel ? (channel.ref ?? channel.channel) : ''
  const places = useBotResultPlaces({
    botId: bot.id,
    hostId: bot.hostId,
    canList: canList && apps.length > 0,
    saved: savedRef,
    // Only Slack has channels a bot can post in before it is in them.
    search: apps.includes('slack') && !asksIssue && !LINK.test(typed) ? typed.replace(/^#/, '') : ''
  })
  const pick = (next: AutomationBotTarget['resultsTo']) => onChange({ ...target, resultsTo: next })

  const threadReady = threadReplies && hasEventThread && target.runsIn === 'new'
  const linear = {
    icon: <AppIcon app="linear" />,
    detail: t('automations.botTarget.linearIssueLabel', 'Linear issue')
  }
  const plain = plainRows({
    target,
    bot,
    threadReady,
    linear,
    pick,
    askIssue: () => {
      setQuery('')
      setAsksIssue(true)
    },
    t
  })
  const key = bot.linear ? parseLinearIssueInput(typed)?.identifier : undefined
  // Saved as typed, since a link also says which Linear workspace.
  const typedIssue: PickerRow[] = key
    ? [
        {
          ...linear,
          id: 'typed-issue',
          title: key,
          onPick: () => pick({ linearIssue: typed, label: key })
        }
      ]
    : []

  const listed = places.listed ?? []
  const inList = new Set(listed.map(({ ref }) => ref))
  const all = [...listed, ...places.found.filter(({ ref }) => !inList.has(ref))]
  const saved = all.find(({ ref }) => ref === savedRef)
  const gone =
    channel !== null &&
    (apps.length === 0 || (places.saved !== undefined && 'gone' in places.saved))
  const savedRow: PickerRow = {
    id: savedRef,
    icon: <AppIcon app={appOf(savedRef)} />,
    title:
      saved?.name ??
      (places.saved && 'name' in places.saved ? places.saved.name : undefined) ??
      (channel ? botResultsPlace(channel) : ''),
    onPick: () => {}
  }
  const several = appsInSeveral(all)
  const rowOf = ({ ref, app, name: title, workspace }: BotResultPlace): PickerRow =>
    ref === savedRef
      ? savedRow
      : {
          id: ref,
          icon: <AppIcon app={app} />,
          title,
          detail: several.has(app) ? workspace : undefined,
          onPick: () => pick({ channel: ref, ref, label: title })
        }
  const matches = matchingPlaces(all, typed)
  const joined = matches.filter(({ joins }) => !joins).map(rowOf)
  const others = matches.filter(({ joins }) => joins).map(rowOf)
  if (channel && !saved && !gone && !typed) {
    joined.unshift(savedRow)
  }
  // Without a whole list, the host looks the name up as the automation is saved.
  const takesNames = places.typedOnly || places.failed || places.failedApps.length > 0
  if (apps.length > 0 && matches.length === 0 && (LINK.test(typed) ? !key : typed && takesNames)) {
    joined.push({
      id: 'typed-channel',
      icon: <CornerDownLeft className={ICON} />,
      title: t('automations.results.useTyped', 'Use “{{place}}”', { place: typed }),
      onPick: () => pick({ channel: typed })
    })
  }
  const first = plain.filter(({ title }) => title.toLowerCase().includes(typed.toLowerCase()))
  const firstFound = typed ? first.length + typedIssue.length : 0
  const note = channelNote({
    places,
    typed,
    name,
    hasApps: apps.length > 0,
    found: matches.length + joined.length + firstFound > 0,
    t
  })
  const sections: PickerSection[] = asksIssue
    ? [
        {
          key: 'issue',
          rows: typedIssue,
          note: key
            ? null
            : t('automations.results.issueHelp', 'Type a key like ENG-123, or paste a link.')
        }
      ]
    : [
        { key: 'places', rows: matches.length > 0 ? first : [...typedIssue, ...first] },
        {
          key: 'joined',
          heading: joined.length > 0 ? t('automations.results.channels', 'Channels') : undefined,
          rows: joined,
          note: others.length > 0 ? null : note
        },
        {
          key: 'others',
          heading: t('automations.results.joins', '{{name}} joins when it posts', { name }),
          rows: others,
          note: others.length > 0 ? note : null
        },
        // A channel's name may read as an issue key (#team-15).
        { key: 'issue', rows: matches.length > 0 ? typedIssue : [] }
      ]
  const failedApps = places.failed ? apps : places.failedApps

  const selectedId = channel ? savedRef : issue ? 'issue' : String(resultsTo)
  return (
    <AutomationListPicker
      label={t('automations.botTarget.resultsTo', 'Send results to')}
      chosen={channel ? savedRow : plain.find(({ id }) => id === selectedId)}
      selectedId={selectedId}
      sections={sections}
      search={{
        value: query,
        placeholder: asksIssue
          ? t('automations.results.issueSearch', 'Issue key or link')
          : t('automations.results.search', 'Search or paste a link'),
        onChange: setQuery
      }}
      failure={
        asksIssue || places.loading || apps.length === 0 || failedApps.length === 0
          ? null
          : t('automations.results.failed', "Couldn't load the channels from {{app}}", {
              app: failedApps.map((app) => CHAT_APPS[app].label).join(', ')
            })
      }
      onRetry={() => void places.load()}
      onOpen={() => {
        setAsksIssue(false)
        void places.load()
      }}
      error={
        choiceProblem(target, bot, { gone, threadReady, threadReplies }, t) ??
        (attempted ? botTargetError(target) : null)
      }
    />
  )
}

function appOf(place: string): keyof typeof CONNECTOR_SOURCE_ICONS {
  const source = explicitRefSourceOf(place)
  return source && isChatAppSource(source) ? source : 'slack'
}
