import { createContext, useMemo } from 'react'
import type { NativeChatFind } from '../../viewport/find/use-native-chat-find'

/** What an opened run's own window needs from the chat around it; standalone runs get the defaults. */
export type NativeChatToolRunWindowFacts = {
  /** A hidden pane lays nothing out, so its rows must keep their last measured sizes. */
  isVisible: boolean
  /** Find searches drawn text, so every row stays drawn while it has a query. */
  findActive: boolean
}

export const NativeChatToolRunWindowContext = createContext<NativeChatToolRunWindowFacts>({
  isVisible: true,
  findActive: false
})
export const NativeChatFindOpenContext = createContext(false)

export function NativeChatToolRunWindowProvider({
  isVisible,
  find,
  children
}: {
  isVisible: boolean
  find: Pick<NativeChatFind, 'isOpen' | 'query'>
  children: React.ReactNode
}): React.JSX.Element {
  const findActive = find.isOpen && find.query !== ''
  const facts = useMemo(() => ({ isVisible, findActive }), [findActive, isVisible])
  return (
    <NativeChatToolRunWindowContext.Provider value={facts}>
      <NativeChatFindOpenContext.Provider value={isVisible && find.isOpen}>
        {children}
      </NativeChatFindOpenContext.Provider>
    </NativeChatToolRunWindowContext.Provider>
  )
}
