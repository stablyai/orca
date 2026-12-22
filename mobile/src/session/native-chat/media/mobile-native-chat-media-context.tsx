import { createContext, type ComponentType, type ReactNode } from 'react'
import type { MobileNativeChatMediaSource } from './mobile-native-chat-media-file'

export type MobileNativeChatMediaProps = {
  pathText: string
  fontScale: number
  onLongPress?: () => void
}

// Keeps rows independent of the player; null where a surface can't open the chat's files.
export const MobileNativeChatMediaContext =
  createContext<ComponentType<MobileNativeChatMediaProps> | null>(null)

export const MobileNativeChatMediaSourceContext = createContext<
  MobileNativeChatMediaSource | undefined
>(undefined)

export function MobileNativeChatMediaProvider({
  player,
  source,
  children
}: {
  player: ComponentType<MobileNativeChatMediaProps> | undefined
  source: MobileNativeChatMediaSource | undefined
  children: ReactNode
}): React.JSX.Element {
  return (
    <MobileNativeChatMediaContext.Provider value={player ?? null}>
      <MobileNativeChatMediaSourceContext.Provider value={source}>
        {children}
      </MobileNativeChatMediaSourceContext.Provider>
    </MobileNativeChatMediaContext.Provider>
  )
}
