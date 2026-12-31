import { useSyncExternalStore, type ComponentProps } from 'react'
import { useWindowDimensions } from 'react-native'
import { TransientToast } from '../../../components/feedback/TransientToast'
import type { ChatDockHeight } from './chat-dock-height'

/** The toast over a chat, above its message box; over a card as tall as the screen it stays low. */
export function ChatToast({
  dock,
  floor,
  bottomInset,
  ...toast
}: ComponentProps<typeof TransientToast> & {
  dock: ChatDockHeight
  /** The room under the box. */
  floor: number
}): React.JSX.Element {
  const height = useSyncExternalStore(dock.subscribe, dock.read)
  const { height: screen } = useWindowDimensions()
  return (
    <TransientToast
      {...toast}
      bottomInset={height > 0 ? floor + Math.min(height, screen / 3) : bottomInset}
    />
  )
}
