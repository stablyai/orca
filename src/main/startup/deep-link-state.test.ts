import { expect, it } from 'vitest'
import { DeepLinkState } from './deep-link-state'

const BOT = 'orca://bot/bot1'
const GROUP = 'orca://bot-group/group1'

it('keeps only the newest of a pending bot link and group link', () => {
  const groupLast = new DeepLinkState()
  groupLast.capture([BOT])
  groupLast.capture([GROUP])
  expect(groupLast.drainArguments()).toEqual([GROUP])

  const botLast = new DeepLinkState()
  botLast.capture([GROUP])
  botLast.capture([BOT])
  expect(botLast.drainArguments()).toEqual([BOT])
})
