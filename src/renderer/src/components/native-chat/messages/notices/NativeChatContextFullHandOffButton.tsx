import { useContext } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { NativeChatActionButton } from '../../composer/controls/NativeChatActionButton'
import { NativeChatContextFullHandOffContext } from '../actions/native-chat-context-full-hand-off'

/** The usage-limit card's Hand off, on the newest row that says the context is full. */
export function NativeChatContextFullHandOffButton({
  rowId
}: {
  rowId: string | undefined
}): React.JSX.Element | null {
  const t = useTranslate()
  const handOff = useContext(NativeChatContextFullHandOffContext)
  return handOff && handOff.rowId === rowId ? (
    <NativeChatActionButton
      label={
        handOff.preparing
          ? t('components.native-chat.usageLimitActions.handOffPreparing', 'Preparing hand off…')
          : t('components.native-chat.usageLimitActions.handOff', 'Hand off to agent')
      }
      disabled={handOff.preparing}
      onClick={handOff.open}
    />
  ) : null
}
