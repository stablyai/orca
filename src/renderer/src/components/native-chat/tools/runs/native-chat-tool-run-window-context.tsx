import { createContext, useMemo } from 'react'
import type { NativeChatFind } from '../../viewport/find/use-native-chat-find'
import { nativeChatFindQuery } from '../../viewport/find/native-chat-find-query'

/** What an opened run's own window needs from the chat around it; standalone runs get the defaults. */
export type NativeChatToolRunWindowFacts = {
  /** A hidden pane lays nothing out, so its rows must keep their last measured sizes. */
  isVisible: boolean
  findOpen: boolean
  /** Find searches drawn text, so every row stays drawn while it has a query. */
  findActive: boolean
}

export const NativeChatToolRunWindowContext = createContext<NativeChatToolRunWindowFacts>({
  isVisible: true,
  findOpen: false,
  findActive: false
})

export function NativeChatToolRunWindowProvider({
  isVisible,
  find,
  children
}: {
  isVisible: boolean
  find: Pick<NativeChatFind, 'isOpen' | 'query'>
  children: React.ReactNode
}): React.JSX.Element {
  const findOpen = isVisible && find.isOpen
  const findActive = findOpen && nativeChatFindQuery(find.query) !== ''
  const facts = useMemo(
    () => ({ isVisible, findActive, findOpen }),
    [findActive, findOpen, isVisible]
  )
  return (
    <NativeChatToolRunWindowContext.Provider value={facts}>
      {children}
    </NativeChatToolRunWindowContext.Provider>
  )
}
