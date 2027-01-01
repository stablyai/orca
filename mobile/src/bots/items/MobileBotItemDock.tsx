// Docked under an item's activity: the agent's question on chat's answer card, or its strip once put
// aside, and the comment box in the card's place.
import { useEffect, useRef, type ReactElement, type ReactNode } from 'react'
import { View, type LayoutChangeEvent } from 'react-native'
import { KeptFold, MovingRows, useDockRoom } from '../../components/list/moving-rows'
import { MotionView } from '../../components/motion/css-transition'
import type { MobileNativeChatCollapsedPrompt } from '../../session/native-chat/input/prompts/MobileNativeChatPromptStrip'
import { useThemedStyles } from '../../theme/themed-styles'
import { MobileBotItemAskStrip } from './MobileBotItemAskCard'
import { mobileBotItemPageStyles } from './MobileBotItemPage.styles'

// The panel draws again for each height the dock reports, so it hears only the one it settles at.
const SETTLED_MS = 60

export function MobileBotItemDock({
  asking,
  typing,
  pad,
  card,
  strip,
  stepRow,
  stepRowHeight,
  onHeight,
  children
}: {
  /** The card is up; the comment box waits folded, its draft kept. */
  asking: boolean
  /** The keyboard is up for it: as in the chat, a typed answer may take all the room above it. */
  typing: boolean
  /** What the page keeps clear under the dock. */
  pad: number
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
  const { room, cap, probe } = useDockRoom({ typing, pad, below })
  return (
    <>
      {probe}
      <MotionView style={asking && [styles.askDock, cap]} onLayout={onLayout}>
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
      </MotionView>
    </>
  )
}
