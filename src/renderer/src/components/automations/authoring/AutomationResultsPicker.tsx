import React, { useState } from 'react'
import { CircleOff, CornerDownLeft, MessageCircle, MessageSquare } from 'lucide-react'
import { CONNECTOR_SOURCE_ICONS } from '@/components/native-chat/NativeChatConnectorAskerTag'
import { useTranslate } from '@/i18n/use-translate'
import { useBotHostHas, useBotHostVerified } from '@/lib/bot-host-status'
import type { AutomationBotTarget } from '#shared/automations/automation-definition'
import {
  AUTOMATION_RESULT_APPS_RUNTIME_CAPABILITY,
  AUTOMATION_RESULT_PLACES_RUNTIME_CAPABILITY
} from '#shared/automations/automation-runtime-capabilities'
import type { ResultsBot, ResultsRow } from '#shared/automations/bot-results-choices'
import { createBotResultsHook } from '#shared/automations/use-bot-result-places'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { matchingPlaces } from './automation-results-choices'
import { AutomationListPicker, type PickerRow } from './AutomationListPicker'
import { botTargetError } from './automation-validation'
import { useBotResultPlaces } from './use-bot-result-places'

export type ResultsPickerBot = ResultsBot & { id: string; hostId: ExecutionHostId }

const useBotResults = createBotResultsHook({ useState }, useBotResultPlaces)

function RowIcon({ icon }: { icon: ResultsRow['icon'] }): React.JSX.Element {
  const Icon =
    icon === 'chat'
      ? MessageSquare
      : icon === 'thread'
        ? MessageCircle
        : icon === 'none'
          ? CircleOff
          : icon === 'typed'
            ? CornerDownLeft
            : CONNECTOR_SOURCE_ICONS[icon]
  return <Icon className="size-3.5" />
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
  const hostId = bot?.hostId ?? LOCAL_EXECUTION_HOST_ID
  const results = useBotResults({
    source: { hostId },
    target,
    bot,
    verified: useBotHostVerified(hostId) && bot !== null,
    anyApp: useBotHostHas(hostId, AUTOMATION_RESULT_APPS_RUNTIME_CAPABILITY),
    hasList: useBotHostHas(hostId, AUTOMATION_RESULT_PLACES_RUNTIME_CAPABILITY),
    hasEventThread,
    threadReplies,
    match: matchingPlaces,
    t
  })
  const shown = ({ icon, to, asksIssue, ...row }: ResultsRow): PickerRow => ({
    ...row,
    icon: <RowIcon icon={icon} />,
    staysOpen: asksIssue,
    onPick: () => {
      if (asksIssue) {
        results.askIssue(true)
      } else if (to) {
        onChange({ ...target, resultsTo: to })
      }
    }
  })
  return (
    <AutomationListPicker
      label={t('automations.botTarget.resultsTo', 'Send results to')}
      chosen={results.chosen && shown(results.chosen)}
      selectedId={results.selectedId}
      sections={results.sections.map((section) => ({ ...section, rows: section.rows.map(shown) }))}
      search={{
        value: results.query,
        placeholder: results.placeholder,
        onChange: results.setQuery
      }}
      waiting={results.waiting}
      failure={results.failure}
      onRetry={results.load}
      onOpen={() => {
        results.askIssue(false)
        results.load()
      }}
      error={results.problem ?? (attempted ? botTargetError(target) : null)}
    />
  )
}
