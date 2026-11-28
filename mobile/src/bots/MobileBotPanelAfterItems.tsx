import type { ReactNode } from 'react'
import type { BotUpNext } from '../../../src/shared/bots/bot-look-around'
import { MobileBotUpNext, type UpNextActions } from './MobileBotUpNext'

export function MobileBotPanelAfterItems({
  automations,
  botName,
  upNext,
  actions
}: {
  automations: ReactNode
  botName: string
  upNext: BotUpNext | null | undefined
  actions: UpNextActions
}) {
  return (
    <>
      {automations}
      {upNext ? <MobileBotUpNext botName={botName} upNext={upNext} actions={actions} /> : null}
    </>
  )
}
