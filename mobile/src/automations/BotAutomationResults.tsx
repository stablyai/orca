// "Send results to" on the phone: the desktop's one list of every place, as a row and the sheet it opens.
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
  type ReactNode
} from 'react'
import { CircleOff, CornerDownLeft, MessageCircle, MessageSquare } from 'lucide-react-native'
import type { AutomationBotTarget } from '#shared/automations/automation-definition'
import { matchingPlaces, type ResultsRow } from '#shared/automations/bot-results-choices'
import {
  createBotResultPlacesHook,
  createBotResultsHook,
  type AskResultPlaces
} from '#shared/automations/use-bot-result-places'
import { createListenerSet } from '#shared/collections/listener-set'
import { CHAT_APPS, isChatAppSource } from '#shared/connectors/chat-app-registry'
import type { BotResultPlace } from '#shared/bots/connectors/bot-result-places'
import type { PhoneBot } from '../bots/core/host-bots-operations'
import { MobileConnectorSourceIcon } from '../bots/connectors/MobileConnectorSourceIcon'
import { ListGroup, ListRow } from '../components/list/ListGroup'
import { filterPickerOptions } from '../components/sheets/picker-option-search'
import { PickerModalContent, type PickerOption } from '../components/sheets/PickerModal'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { SettingsNote } from '../settings/settings-screen-frame'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { readAcrossReconnect } from '../transport/rpc/read-across-reconnect'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { PresentAutomationSheet } from './AutomationSheets'
import { resultPlacesRead } from './result-places-read'

type BotResultsAsked = {
  client: RpcClient | null
  target: AutomationBotTarget
  bot: PhoneBot
  /** Its computer looks channels up in every app, not in Slack alone. */
  anyApp: boolean
  hasEventThread: boolean
  threadReplies: boolean
  onChange: (target: AutomationBotTarget) => void
}

// Every row is drawn, and thousands would hold the phone up for seconds.
const MOST_CHANNELS = 300

const useBotResults = createBotResultsHook<{ ask: AskResultPlaces }>(
  { useState },
  createBotResultPlacesHook({ useEffect, useState })
)

const match = (places: readonly BotResultPlace[], query: string) =>
  matchingPlaces(places, query, (named, typed) =>
    filterPickerOptions(
      named.map((place) => ({ place, label: place.displayName, subtitle: place.project })),
      typed
    ).map(({ place }) => place)
  )

function useResults({ client, onChange, ...asked }: BotResultsAsked) {
  const t = useMobileTranslation()
  const ask = useCallback<AskResultPlaces>(
    async (params, signal) => {
      if (!client) {
        throw new Error('Not connected')
      }
      const read = () => resultPlacesRead.request(client, params)
      return resultPlacesRead.interpret(await readAcrossReconnect(client, read, signal))
    },
    [client]
  )
  const results = useBotResults({
    ...asked,
    source: { ask },
    verified: true,
    hasList: true,
    match,
    most: MOST_CHANNELS,
    t
  })
  return {
    ...results,
    pick: ({ to, asksIssue }: ResultsRow) => {
      if (asksIssue) {
        results.askIssue(true)
      } else if (to) {
        onChange({ ...asked.target, reportChatId: undefined, resultsTo: to })
      }
    }
  }
}

/** The editor's one list, for the sheet, which is drawn outside the editor's own drawer. */
function createBotResultsList() {
  let results: ReturnType<typeof useResults> | null = null
  const { subscribe, notify } = createListenerSet()
  return {
    subscribe,
    read: () => results,
    show: (next: ReturnType<typeof useResults>) => {
      results = next
      notify()
    }
  }
}

export type BotResultsList = ReturnType<typeof createBotResultsList>

const PLAIN_ICONS = {
  chat: MessageSquare,
  thread: MessageCircle,
  none: CircleOff,
  typed: CornerDownLeft
}

function ResultsIcon({ icon }: { icon: ResultsRow['icon'] }) {
  const colors = useMobileColors()
  if (icon === 'chat' || icon === 'thread' || icon === 'none' || icon === 'typed') {
    const Icon = PLAIN_ICONS[icon]
    return <Icon size={18} color={colors.textSecondary} strokeWidth={1.8} />
  }
  return <MobileConnectorSourceIcon source={icon} size={16} />
}

/** An icon alone says which app a row is in, and two apps may each have a "#general". */
const spokenLabel = ({ icon, title, detail }: ResultsRow): string =>
  [title, isChatAppSource(icon) && CHAT_APPS[icon].label, detail].filter(Boolean).join(', ')

/** The chosen place, with the rows that go with it, and why it no longer works under them. */
export function BotResultsGroup({
  asked,
  present,
  disabled,
  children
}: {
  asked: BotResultsAsked
  present: PresentAutomationSheet
  disabled: boolean
  children: ReactNode
}) {
  const results = useResults(asked)
  const [list] = useState(createBotResultsList)
  useLayoutEffect(() => list.show(results))
  const { chosen, problem } = results
  return (
    <>
      <ListGroup>
        <ListRow
          leading={chosen && <ResultsIcon icon={chosen.icon} />}
          title={chosen?.title ?? ''}
          subtitle={chosen?.detail}
          accessibilityLabel={chosen && spokenLabel(chosen)}
          picker={!disabled}
          disabled={disabled}
          onPress={() => {
            results.askIssue(false)
            results.load()
            present({ kind: 'results', list })
          }}
        />
        {children}
      </ListGroup>
      {problem ? <SettingsNote alert>{problem}</SettingsNote> : null}
    </>
  )
}

export function BotResultsSheet({ list, onClose }: { list: BotResultsList; onClose: () => void }) {
  const t = useMobileTranslation()
  const results = useSyncExternalStore(list.subscribe, list.read)
  if (!results) {
    return null
  }
  const rows = results.sections.flatMap((section) => section.rows)
  const option = (row: ResultsRow): PickerOption => ({
    value: row.id,
    label: row.title,
    subtitle: row.detail,
    spokenLabel: spokenLabel(row),
    staysOpen: row.asksIssue,
    renderIcon: () => <ResultsIcon icon={row.icon} />
  })
  return (
    <PickerModalContent
      title={t('automations.botTarget.resultsTo', 'Send results to')}
      options={[]}
      selected={results.selectedId}
      searchable
      searchPlaceholder={results.placeholder}
      live={{
        sections: results.sections.map(({ key, heading, note, rows: options }) => ({
          key,
          title: heading,
          note,
          options: options.map(option)
        })),
        query: results.query,
        onQueryChange: results.setQuery,
        focusSearch: results.asksIssue
      }}
      error={results.failure}
      onRetry={results.load}
      onSelect={(id) => {
        const row = rows.find((each) => each.id === id)
        if (row) {
          results.pick(row)
        }
      }}
      onClose={onClose}
    />
  )
}
