import React, { useState } from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { AutomationBotResultsTo } from '../../../../../shared/automations/automation-definition'
import type { WebhookCallRow } from '../../../../../shared/rpc-contract/webhooks-params'
import { NativeChatMessageTimestamp } from '../../native-chat/messages/rows/NativeChatMessageTimestamp'
import { BotConnectorCaption } from '../bot-connector-people'
import { useWebhookCalls } from './use-webhook-data'
import { webhookCallLine } from './webhook-call-copy'
import { webhookErrorMessage } from './webhook-copy'
import { visibleWithOverflow } from '../../../../../shared/list-overflow'

// Closed lists show this many; Show all reveals the rest the host returned.
const SHOWN_CALLS = 5

function callTime(row: WebhookCallRow): number {
  return row.kind === 'call' ? row.receivedAt : row.minute
}

function rowKey(row: WebhookCallRow): string {
  return row.kind === 'call' ? row.callId : `${row.kind}:${row.minute}`
}

/** Recent calls: the cloud's verdict for each call, then what the bot's computer did with it. */
export function WebhookRecentCalls({
  target,
  hookId,
  botName,
  resultsTo
}: {
  target: RuntimeClientTarget
  hookId: string
  botName: string
  resultsTo: AutomationBotResultsTo
}): React.JSX.Element {
  const t = useTranslate()
  const read = useWebhookCalls(target, hookId)
  const [showAll, setShowAll] = useState(false)
  const calls = read.status === 'ready' ? read.value : []
  const collapsed = visibleWithOverflow(calls, SHOWN_CALLS)
  const shown = showAll ? calls : collapsed.visible
  return (
    <div className="@container/calls mt-3">
      <BotConnectorCaption
        title={t('bots.webhooks.recentCalls', 'Recent calls')}
        count={read.status === 'ready' ? calls.length : undefined}
        action={
          collapsed.hiddenCount > 0 ? (
            <Button variant="ghost" size="xs" onClick={() => setShowAll((value) => !value)}>
              {showAll
                ? t('bots.webhooks.showFewer', 'Show fewer')
                : t('bots.webhooks.showAll', 'Show all')}
            </Button>
          ) : null
        }
      />
      {read.status === 'failed' ? (
        <p className="text-xs text-muted-foreground">
          {webhookErrorMessage(read.error, botName, target)}
        </p>
      ) : read.status === 'ready' && calls.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {t('bots.webhooks.noCalls', 'No calls yet.')}
        </p>
      ) : (
        <ul className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-2 gap-y-2 @min-[28rem]/calls:grid-cols-[auto_auto_minmax(0,1fr)] @min-[28rem]/calls:gap-x-3">
          {shown.map((row) => {
            const line = webhookCallLine(row, botName, resultsTo)
            return (
              <li
                key={rowKey(row)}
                className="col-span-full grid grid-cols-subgrid items-baseline gap-y-0.5 text-xs"
              >
                <NativeChatMessageTimestamp
                  timestamp={callTime(row)}
                  className="text-balance whitespace-normal text-muted-foreground"
                />
                <span className="text-right font-medium text-foreground @min-[28rem]/calls:text-left">
                  {line.label}
                </span>
                <span className="col-span-full text-pretty text-muted-foreground [overflow-wrap:anywhere] empty:hidden @min-[28rem]/calls:col-auto">
                  {line.detail}
                </span>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
