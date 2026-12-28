import { useMemo, useState } from 'react'
import type { AgentSessionOptionResult } from '../../../../../../src/shared/agent-session/agent-session-wire'
import { agentSessionWriteNoticeParts } from '../../../../../../src/shared/agent-session/failures/agent-session-refusal-notice'
import { AUTO_COMPACT_WINDOW_OPTION_ID } from '../../../../../../src/shared/agent-session/options/auto-compact-window'
import type { AgentSessionOptionsResult } from '../../../../../../src/shared/agent-session/options/protocol/agent-session-options-result'
import { translate } from '../../../../i18n/mobile-i18n'
import { mobileAgentSessionWriteNoticeText } from '../../agent-session/agent-session-write-notice-copy'
import type { MobileStructuredAgentMutate } from '../../agent-session/use-mobile-structured-agent-mutation'

type SavedWindow = NonNullable<AgentSessionOptionsResult['autoCompactWindow']>

export type MobileStructuredAutoCompactWindow = {
  /** The chat's saved value, or the pick being saved over it. */
  value: string
  pending: boolean
  /** Why it can't be changed now: the host's environment decides it, or the chat isn't connected. */
  blocked: 'environment' | 'offline' | null
  save: (value: string) => void
}

type Pick = {
  sessionId: string
  value: string
  /** Unset while the save is out; then the answer it outdates, which the next read replaces. */
  savedOver?: SavedWindow
}

/** The chat's auto-compact window. Kept off the option picks: those ride along with each message
 *  and become new-chat defaults, and this must do neither. */
export function useMobileStructuredAutoCompactWindow(args: {
  saved: SavedWindow | undefined
  sessionId: string | null
  /** Connected and attached, so a save can go out now. */
  live: boolean
  mutate: MobileStructuredAgentMutate
  reread: () => void
  onError?: (message: string) => void
}): MobileStructuredAutoCompactWindow | null {
  const { saved, sessionId, live, mutate, reread, onError } = args
  const [pick, setPick] = useState<Pick | null>(null)
  return useMemo(() => {
    if (!saved || !sessionId) {
      return null
    }
    // One hook serves every chat tab, so a pick shows only in its own chat.
    const own = pick?.sessionId === sessionId ? pick : null
    const pending = own !== null && own.savedOver === undefined
    const value = own && (pending || own.savedOver === saved) ? own.value : saved.value
    const blocked = saved.environmentOverride ? 'environment' : live ? null : 'offline'
    return {
      value,
      pending,
      blocked,
      save: (next) => {
        if (pending || blocked !== null || next === value) {
          return
        }
        const mine: Pick = { sessionId, value: next }
        setPick(mine)
        void mutate<AgentSessionOptionResult>('agentSession.setOption', 'agentSession.setOption', {
          key: AUTO_COMPACT_WINDOW_OPTION_ID,
          value: next
        }).then((result) => {
          if (result.status === 'unknown') {
            onError?.(
              mobileAgentSessionWriteNoticeText(
                agentSessionWriteNoticeParts({ kind: 'unconfirmed' }, 'option'),
                translate
              )
            )
          }
          const settled = result.status === 'accepted' ? { ...mine, savedOver: saved } : null
          setPick((current) => (current === mine ? settled : current))
          reread()
        })
      }
    }
  }, [saved, sessionId, live, mutate, reread, onError, pick])
}
