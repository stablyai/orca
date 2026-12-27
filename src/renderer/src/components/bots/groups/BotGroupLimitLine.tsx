import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { botTarget } from '@/lib/bot-hosts'
import { useNow } from '@/lib/window-activity/use-now'
import { getStructuredAgentSessionStatusFeed } from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  botGroupLimitText,
  botGroupLimitTurn,
  type BotGroupLimitTurn
} from '../../../../../shared/bots/groups/bot-group-limit-line'

type Member = { hostId: ExecutionHostId; sessionId: string }

/** Under an answer a usage limit ended: that it did, and when the bot goes on. */
export function BotGroupLimitLine({
  items,
  ...member
}: Member & { items: readonly AgentJournalRenderItem[] }): React.JSX.Element | null {
  const limit = botGroupLimitTurn(items)
  return limit ? <LimitLine {...member} limit={limit} /> : null
}

function LimitLine({
  hostId,
  sessionId,
  limit
}: Member & { limit: BotGroupLimitTurn }): React.JSX.Element {
  const t = useTranslate()
  const locale = useIntlLocale()
  const target = botTarget({ hostId })
  const feed = useMemo(() => getStructuredAgentSessionStatusFeed(target), [target])
  useEffect(() => feed.activate(), [feed])
  const subscribe = useCallback(
    (listener: () => void) => feed.subscribeSession(sessionId, listener),
    [feed, sessionId]
  )
  const cut = useSyncExternalStore(
    subscribe,
    () => feed.getSnapshot().get(sessionId)?.usageLimitContinue
  )
  return <p className="text-sm">{botGroupLimitText(t, limit, cut, useNow(60_000), locale)}</p>
}
