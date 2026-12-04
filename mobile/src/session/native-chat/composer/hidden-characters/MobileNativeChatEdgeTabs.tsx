import type { RefObject } from 'react'
import type { TextInputInstance } from 'react-native'
import { MobileNativeChatQuoteTab } from '../quotes/MobileNativeChatQuoteTab'
import { MobileNativeChatHiddenCharactersTab } from './MobileNativeChatHiddenCharactersTab'
import type { MobileNativeChatHiddenCharacters } from './use-mobile-native-chat-hidden-characters'

/** The composer's top-edge tabs about text added from outside: the selected-reply quote offer and
 *  what hidden characters left the draft. */
export function MobileNativeChatEdgeTabs({
  value,
  onChangeText,
  fieldRef,
  hidden,
  editSession
}: {
  value: string
  onChangeText: (text: string) => void
  fieldRef: RefObject<TextInputInstance | null>
  hidden: MobileNativeChatHiddenCharacters
  /** A queued message being edited offers no quote. */
  editSession?: object
}): React.JSX.Element {
  return (
    <>
      {editSession ? null : (
        <MobileNativeChatQuoteTab
          value={value}
          fieldRef={fieldRef}
          onChangeText={(next) => onChangeText(hidden.stripEdit(value, next))}
        />
      )}
      {hidden.removal ? (
        <MobileNativeChatHiddenCharactersTab removal={hidden.removal} dismiss={hidden.dismiss} />
      ) : null}
    </>
  )
}
