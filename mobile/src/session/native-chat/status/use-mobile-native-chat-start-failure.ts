import { useMemo } from 'react'
import { withoutComposerStartFailures } from '#shared/agent-session/failures/agent-session-composer-start-failure'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { noteMobileNativeChatSetupRowsSubset } from '../transcript/bot-cards/mobile-native-chat-setup-run'

/** Moves a failed start out of the drawn rows; the composer says it until the agent runs again. */
export function useMobileNativeChatStartFailure(
  rows: NativeChatMessage[],
  messages: readonly NativeChatMessage[],
  { structured, failedId }: { structured: boolean; failedId: string | null }
): { rows: NativeChatMessage[]; startFailure: NativeChatMessage | null } {
  const shown = useMemo(() => {
    if (!structured) {
      return rows
    }
    const kept = withoutComposerStartFailures(rows)
    noteMobileNativeChatSetupRowsSubset(kept, rows)
    return kept
  }, [rows, structured])
  const startFailure =
    failedId === null ? null : (messages.findLast((message) => message.id === failedId) ?? null)
  return { rows: shown, startFailure }
}
