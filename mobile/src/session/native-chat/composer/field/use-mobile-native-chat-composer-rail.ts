import { useNavRail, useNavRailRoomOverKeyboard } from '../../../../layout/nav-rail'

/** Which of the composer's buttons stand in the side strip. */
export type MobileNativeChatComposerRail = {
  stop: boolean
  /** Send, while a message is being typed. */
  message: boolean
  /** + beside it, where the strip over the keyboard also holds Back and Stop. */
  add: boolean
}

/** In a side strip Stop always stands there, so a draft or a recording never hides it; what a message needs joins it over the keyboard. */
export function useMobileNativeChatComposerRail(typing: boolean): MobileNativeChatComposerRail {
  const inRail = useNavRail()
  const room = useNavRailRoomOverKeyboard()
  const stop = inRail && (room === null || room >= 3)
  const message = stop && typing && room !== null
  return { stop, message, add: message && room >= 4 }
}
