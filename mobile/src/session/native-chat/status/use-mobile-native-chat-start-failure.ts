import { useMemo } from 'react'
import {
  agentSessionComposerStartFailureId,
  withoutComposerStartFailures
} from '#shared/agent-session/failures/agent-session-composer-start-failure'
import { rowsBesideStreamedText } from '#shared/agent-session/view/structured-agent-session-streamed-text-rows'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import type { NativeChatTurnJournal } from '#shared/native-chat/transcript/turns/native-chat-turn-membership'
import { noteMobileNativeChatSetupRowsSubset } from '../transcript/bot-cards/mobile-native-chat-setup-run'

/** Moves a failed start out of the drawn rows; the composer says it until the agent runs again. */
export function useMobileNativeChatStartFailure(
  rows: NativeChatMessage[],
  messages: readonly NativeChatMessage[],
  journal: NativeChatTurnJournal | null
): { rows: NativeChatMessage[]; startFailure: NativeChatMessage | null } {
  const structured = journal !== null
  const shown = useMemo(() => {
    if (!structured) {
      return rows
    }
    const kept = withoutComposerStartFailures(rows)
    noteMobileNativeChatSetupRowsSubset(kept, rows)
    return kept
  }, [rows, structured])
  const items = journal && rowsBesideStreamedText(journal.items)
  const submissions = journal?.submissions
  const failedId = useMemo(
    () => (items && submissions ? agentSessionComposerStartFailureId(items, submissions) : null),
    [items, submissions]
  )
  const startFailure =
    failedId === null ? null : (messages.findLast((message) => message.id === failedId) ?? null)
  return { rows: shown, startFailure }
}
