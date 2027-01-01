import { useMemo, useState } from 'react'
import { agentSessionComposerStartFailureId } from '#shared/agent-session/failures/agent-session-composer-start-failure'
import { readWholeAgentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureDetails } from '#shared/agent-session/failures/agent-session-start-problem-words'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '#shared/agent-session/journal/agent-session-journal-types'
import { rowsBesideStreamedText } from '#shared/agent-session/view/structured-agent-session-streamed-text-rows'
import { structuredAgentSessionStatusBlock } from '#shared/agent-session/view/structured-agent-session-status-block'
import { useTranslate } from '@/i18n/use-translate'
import { sayAgentSessionFailureTranslated } from '@/lib/agent-session/failure-text/agent-session-failure-words-text'
import type { NativeChatComposerNotice } from '../../composer/controls/native-chat-composer-notice'
import { nativeChatProviderDetails } from '../diagnostics/NativeChatProviderDetails'
import { nativeChatFailureNoticeText } from './native-chat-failure-notice-text'
import { nativeChatHostDetailText } from './native-chat-host-detail-text'

/** Says a failed start above the composer until the agent runs again or the reader dismisses it. */
export function useNativeChatStartFailureNotice(input: {
  journalItems: readonly AgentJournalRenderItem[]
  submissions: readonly AgentJournalSubmission[]
  /** The host is starting the agent again, or has it running. */
  agentUp: boolean
  agentName: string
  host: { hostLabel: string | null; remoteHost: boolean; wslDistro?: string | null }
}): NativeChatComposerNotice | null {
  const t = useTranslate()
  const [dismissedId, setDismissedId] = useState<string | null>(null)
  const rows = rowsBesideStreamedText(input.journalItems)
  const failed = useMemo(() => {
    const itemId = agentSessionComposerStartFailureId(rows, input.submissions)
    const item = itemId === null ? undefined : rows.findLast((row) => row.itemId === itemId)
    return item?.body.kind === 'status'
      ? { itemId, block: structuredAgentSessionStatusBlock(item.body, item.turnScope, item.itemId) }
      : null
  }, [rows, input.submissions])
  if (!failed || input.agentUp || failed.itemId === dismissedId) {
    return null
  }
  const { block, itemId } = failed
  const { agentName, host } = input
  const failure = readWholeAgentSessionFailureFact(block.failure)
  const text = nativeChatFailureNoticeText({ text: block.text, failure, agentName, ...host, t })
  const report = agentSessionFailureDetails(failure, sayAgentSessionFailureTranslated)
  const detail =
    report && report.trim() !== text.trim() ? nativeChatHostDetailText(report, t) : undefined
  return {
    key: 'start-failure',
    kind: 'error',
    text,
    details: nativeChatProviderDetails(block, detail, t)?.body,
    failure: { block, agentName },
    onDismiss: () => setDismissedId(itemId)
  }
}
