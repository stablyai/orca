import { useCallback, useEffect, useState } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  NATIVE_CHAT_ESCAPE_CONFIRM_MS,
  nativeChatEscapeStopBehavior
} from '../../../../../../shared/native-chat/input/composer/native-chat-escape-stop'

/** What Escape does to a running turn, by setting: by default the first press arms Stop and a second one stops. */
export function useNativeChatEscapeStop(args: {
  canStop: boolean
  /** The chat and turn a press arms; a press never carries over to another. */
  turnKey: string
  interrupt: () => void
}): { escapeStopArmed: boolean; pressEscape: (() => void) | undefined } {
  const { canStop, turnKey, interrupt } = args
  const behavior = useAppStoreKey('settings', nativeChatEscapeStopBehavior)
  const confirms = canStop && behavior === 'confirm'
  const [armedTurn, setArmedTurn] = useState<string | null>(null)
  const escapeStopArmed = confirms && armedTurn === turnKey
  useEffect(() => {
    if (!escapeStopArmed) {
      return
    }
    const disarm = () => setArmedTurn(null)
    const timer = setTimeout(disarm, NATIVE_CHAT_ESCAPE_CONFIRM_MS)
    return () => {
      clearTimeout(timer)
      disarm()
    }
  }, [escapeStopArmed])
  const pressEscape = useCallback(() => {
    if (confirms && !escapeStopArmed) {
      setArmedTurn(turnKey)
      return
    }
    setArmedTurn(null)
    interrupt()
  }, [confirms, escapeStopArmed, interrupt, turnKey])
  return { escapeStopArmed, pressEscape: behavior === 'ignore' ? undefined : pressEscape }
}
