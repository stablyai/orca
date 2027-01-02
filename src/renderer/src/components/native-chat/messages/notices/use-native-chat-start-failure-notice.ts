import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { readWholeAgentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureDetails } from '#shared/agent-session/failures/agent-session-start-problem-words'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '#shared/agent-session/journal/agent-session-journal-types'
import { createUseAgentSessionStartFailureId } from '#shared/agent-session/view/agent-session-start-failure-recovery'
import { rowsBesideStreamedText } from '#shared/agent-session/view/structured-agent-session-streamed-text-rows'
import { structuredAgentSessionStatusBlock } from '#shared/agent-session/view/structured-agent-session-status-block'
import {
  nativeChatForkInventory,
  nativeChatLatestForkItemId
} from '#shared/native-chat/transcript/turns/native-chat-fork-offer'
import { useTranslate } from '@/i18n/use-translate'
import { sayAgentSessionFailureTranslated } from '@/lib/agent-session/failure-text/agent-session-failure-words-text'
import type { NativeChatComposerNotice } from '../../composer/controls/native-chat-composer-notice'
import type { NativeChatForkSurface } from '../actions/use-native-chat-fork'
import { nativeChatProviderDetails } from '../diagnostics/NativeChatProviderDetails'
import { nativeChatFailureNoticeText } from './native-chat-failure-notice-text'
import { nativeChatHostDetailText } from './native-chat-host-detail-text'

const useStartFailureId = createUseAgentSessionStartFailureId({
  useEffect,
  useMemo,
  useSyncExternalStore
})

/** Says a failed start above the composer until the agent runs again or the reader dismisses it. */
export function useNativeChatStartFailureNotice(input: {
  /** The live tail, not an older window the reader may be browsing. */
  live: { items: readonly AgentJournalRenderItem[]; submissions: readonly AgentJournalSubmission[] }
  phase: 'starting' | 'ready' | null
  agentName: string
  host: { hostLabel: string | null; remoteHost: boolean; wslDistro?: string | null }
  /** The chat's fork, offered when another app has the conversation open. */
  fork?: NativeChatForkSurface
  /** A new bot's first screen says it, in its own shorter words. */
  onFirstScreen?: boolean
}): NativeChatComposerNotice | null {
  const t = useTranslate()
  const [dismissedId, setDismissedId] = useState<string | null>(null)
  const itemId = useStartFailureId({ ...input.live, phase: input.phase })
  const rows = rowsBesideStreamedText(input.live.items)
  const block = useMemo(() => {
    const item = itemId === null ? undefined : rows.findLast((row) => row.itemId === itemId)
    return item?.body.kind === 'status'
      ? structuredAgentSessionStatusBlock(item.body, item.turnScope, item.itemId)
      : null
  }, [rows, itemId])
  const failure = useMemo(
    () => (block ? readWholeAgentSessionFailureFact(block.failure) : undefined),
    [block]
  )
  const { fork } = input
  const contextFloorSequence = fork?.contextFloorSequence
  const openElsewhere = failure?.kind === 'conversationOpenElsewhere'
  // From the live tail: nothing ran since the failure, so its newest reply is finished.
  const forkThrough = useMemo(
    () =>
      openElsewhere && contextFloorSequence !== undefined
        ? nativeChatLatestForkItemId(rows, {
            contextFloorSequence,
            forkableItemIds: nativeChatForkInventory(rows).forkableItemIds
          })
        : undefined,
    [openElsewhere, contextFloorSequence, rows]
  )
  const { agentName, onFirstScreen = false } = input
  const { hostLabel, remoteHost, wslDistro } = input.host
  return useMemo(() => {
    if (!block || itemId === dismissedId) {
      return null
    }
    const forking = fork?.pendingItemId != null
    const action =
      forkThrough && fork?.support.kind === 'known'
        ? {
            label: forking
              ? t('components.native-chat.fork.pending', 'Forking this chat…')
              : t('components.native-chat.fork.lockedAction', 'Fork chat'),
            disabled: forking,
            onClick: () => void fork.request(forkThrough)
          }
        : undefined
    const text = nativeChatFailureNoticeText({
      text: block.text,
      failure,
      agentName,
      ...(onFirstScreen && { view: 'firstScreen' }),
      hostLabel,
      remoteHost,
      wslDistro,
      t
    })
    const report = agentSessionFailureDetails(failure, sayAgentSessionFailureTranslated)
    const detail =
      report && report.trim() !== text.trim() ? nativeChatHostDetailText(report, t) : undefined
    return {
      key: 'start-failure',
      kind: 'error',
      text: action
        ? t(
            'components.native-chat.fork.lockedHint',
            'This chat is open in another app, terminal or chat. Close it there, or fork it.'
          )
        : text,
      action,
      details: nativeChatProviderDetails(block, detail, t)?.body,
      failure: { block, agentName },
      onDismiss: () => setDismissedId(itemId)
    }
  }, [
    block,
    itemId,
    dismissedId,
    forkThrough,
    fork,
    failure,
    agentName,
    onFirstScreen,
    hostLabel,
    remoteHost,
    wslDistro,
    t
  ])
}
