import { useEffect } from 'react'
import {
  dropNativeChatTurnHeldOptionPicks,
  holdNativeChatOptionPicksDuringTurns,
  type NativeChatTurnHeldOptionSurface
} from '../../../../../../src/shared/native-chat/input/session-options/native-chat-turn-held-option-surface'
import type { NativeChatPtySessionOptionsSurface } from '../../../../../../src/shared/native-chat/input/session-options/native-chat-pty-session-options'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { mobileHeldPickFailedMessage } from './native-chat-session-option-copy'

/** Holds the chat's picks through turns; a held pick that later fails reports why. */
export function holdMobileOptionPicksDuringTurns(
  surface: NativeChatPtySessionOptionsSurface,
  identity: string,
  t: Translate,
  onFailed: (message: string) => void
): NativeChatTurnHeldOptionSurface {
  return holdNativeChatOptionPicksDuringTurns({
    surface,
    scopeKey: identity,
    onHeldPickFailed: () => onFailed(mobileHeldPickFailedMessage(t))
  })
}

/** Holds picks while the agent works; another chat or agent drops picks still waiting for this one's turn. */
export function useMobileTurnHeldOptionPicks(
  surface: NativeChatTurnHeldOptionSurface | null,
  identity: string | null,
  isWorking: boolean
): void {
  useEffect(() => {
    surface?.setWorking(isWorking)
  }, [isWorking, surface])
  useEffect(
    () => () => {
      if (identity) {
        dropNativeChatTurnHeldOptionPicks(identity)
      }
    },
    [identity]
  )
}
