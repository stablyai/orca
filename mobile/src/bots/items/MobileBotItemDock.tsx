// Docked under an item's activity: the agent's question on chat's answer card, or its strip once put
// aside, and the comment box in the card's place.
import { useEffect, useRef, type ReactElement, type ReactNode } from 'react'
import { View, type LayoutChangeEvent } from 'react-native'
import { KeptFold, MovingRows, useDockRoom } from '../../components/list/moving-rows'
import type { MobileNativeChatCollapsedPrompt } from '../../session/native-chat/input/prompts/MobileNativeChatPromptStrip'
import { useThemedStyles } from '../../theme/themed-styles'
import { MobileBotItemAskStrip } from './MobileBotItemAskCard'
import { mobileBotItemPageStyles } from './MobileBotItemPage.styles'

// The panel draws again for each height the dock reports, so it hears only the one it settles at.
const SETTLED_MS = 60

export function MobileBotItemDock({
  asking,
  typing,
  card,
  strip,
  stepRow,
  stepRowHeight,
  onHeight,
  children
}: {
  /** The card is up; the comment box waits folded, its draft kept. */
  asking: boolean
  /** The keyboard is up: as in the chat, a typed answer may take all the room above it. */
  typing: boolean
  card: ReactNode
  strip: MobileNativeChatCollapsedPrompt | null
  stepRow: ReactElement | null
  stepRowHeight: number
  onHeight: (height: number) => void
  children: ReactNode
}) {
  const styles = useThemedStyles(mobileBotItemPageStyles)
  const settles = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(settles.current), [])
  const onLayout = ({ nativeEvent }: LayoutChangeEvent) => {
    clearTimeout(settles.current)
    settles.current = setTimeout(() => onHeight(nativeEvent.layout.height), SETTLED_MS)
  }
  const below = stepRow ? stepRowHeight : 0
  // As the dock's own cap leaves the card.
  const { room, probe } = useDockRoom(typing ? 1 : 0.6, below)
  return (
    <>
      {probe}
      <View style={asking && [styles.askDock, typing && styles.askDockTyping]} onLayout={onLayout}>
        <View style={styles.askSlot}>
          <KeptFold
            open={asking}
            room={room}
            // A toast over it lifts with it, not once it is there.
            onOpens={(height) => onHeight(height + below)}
          >
            {card}
          </KeptFold>
        </View>
        <MovingRows taps>
          {strip ? <MobileBotItemAskStrip key="strip" prompt={strip} /> : null}
        </MovingRows>
        <KeptFold open={!asking}>{children}</KeptFold>
        {stepRow}
      </View>
    </>
  )
}
