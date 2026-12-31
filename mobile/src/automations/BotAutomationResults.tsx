// "Send results to" on the phone: the desktop's one list of every place, as a row and the sheet it opens.
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { CircleOff, CornerDownLeft, MessageCircle, MessageSquare } from 'lucide-react-native'
import type { AutomationBotTarget } from '#shared/automations/automation-definition'
import { matchingPlaces, type ResultsRow } from '#shared/automations/bot-results-choices'
import {
  createBotResultPlacesHook,
  createBotResultsHook,
  type AskResultPlaces
} from '#shared/automations/use-bot-result-places'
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

export type BotResultsAsked = {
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

const useBotResults = createBotResultsHook<{ ask: AskResultPlaces; startsOpen: boolean }>(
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

function useResults({ client, ...asked }: Omit<BotResultsAsked, 'onChange'>, startsOpen: boolean) {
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
  return useBotResults({
    ...asked,
    source: { ask, startsOpen },
    verified: true,
    hasList: true,
    match,
    most: MOST_CHANNELS,
    t
  })
}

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
  const { chosen, problem } = useResults(asked, false)
  const title = chosen?.title ?? ''
  return (
    <>
      <ListGroup>
        <ListRow
          leading={chosen && <ResultsIcon icon={chosen.icon} />}
          title={title}
          subtitle={chosen?.detail}
          accessibilityLabel={[title, chosen?.detail].filter(Boolean).join(', ')}
          picker={!disabled}
          disabled={disabled}
          onPress={() => present({ kind: 'results', ...asked })}
        />
        {children}
      </ListGroup>
      {problem ? <SettingsNote alert>{problem}</SettingsNote> : null}
    </>
  )
}

export function BotResultsSheet({
  asked,
  onClose
}: {
  asked: BotResultsAsked
  onClose: () => void
}) {
  const t = useMobileTranslation()
  const results = useResults(asked, true)
  const rows = results.sections.flatMap((section) => section.rows)
  const option = ({ id, icon, title, detail, asksIssue: staysOpen }: ResultsRow): PickerOption => ({
    value: id,
    label: title,
    subtitle: detail,
    staysOpen,
    renderIcon: () => <ResultsIcon icon={icon} />
  })
  return (
    <PickerModalContent
      title={t('automations.botTarget.resultsTo', 'Send results to')}
      options={[]}
      selected={results.selectedId}
      searchable
      searchPlaceholder={results.placeholder}
      live={{
        sections: results.sections.map(({ heading, note, rows: options }) => ({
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
        if (row?.asksIssue) {
          results.askIssue(true)
        } else if (row?.to) {
          asked.onChange({ ...asked.target, resultsTo: row.to })
        }
      }}
      onClose={onClose}
    />
  )
}
