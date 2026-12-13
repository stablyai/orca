// Reads a bot's uploaded picture as its Bots sidebar row does (again when its host comes back, or when
// another view loads it) and hands it to the dock's bridge, by the dock's picture key.
import { useEffect } from 'react'
import type { Bot } from '../../../../shared/bot-types'
import { botDockPictureKey } from '../../../../shared/bots/bot-dock-snapshot'
import { useBotAvatarLook } from '../bots/bot-avatar-image'

export type BotDockPictureReport = (key: string, src: string | null) => void

export function BotDockPictureWatch({
  bot,
  onPicture
}: {
  bot: Bot
  onPicture: BotDockPictureReport
}): null {
  const { src } = useBotAvatarLook(bot)
  const key = botDockPictureKey(bot)
  useEffect(() => {
    onPicture(key, src)
  }, [key, src, onPicture])
  useEffect(() => () => onPicture(key, null), [key, onPicture])
  return null
}
