import { expect, it, vi } from 'vitest'
import { botChatFoldKey } from '../../../shared/bots/bot-chat-tree'
import type { WindowClaim } from '../../../shared/window-ownership/window-claims'

vi.mock('../window-list/app-window-list-coordinator', () => ({ appWindowList: {} }))

import { foldsForNewWindow } from './window-folds'

const bot = (botId: string): WindowClaim => ({
  kind: 'bot',
  hostId: 'local',
  botId,
  homeWorkspaceKey: `folder:${botId}`
})
const chat = (botId: string) => botChatFoldKey('local', botId, 'one')

it('reads each source window once, and takes a chat only from the window its bot left', () => {
  const reads: string[] = []
  const folds = foldsForNewWindow(
    [bot('x1'), bot('x2'), bot('y1'), bot('y2')],
    (claim) => (claim.kind === 'bot' && claim.botId.startsWith('x') ? 'win-b' : 'win-a'),
    (windowKey) => {
      reads.push(windowKey)
      const fold = windowKey === 'win-b' ? 'open' : 'folded'
      return {
        collapsedGroups: ['bots', `from:${windowKey}`],
        botChatFolds: { [chat('x1')]: fold, [chat('y1')]: fold }
      }
    }
  )

  expect(reads).toEqual(['win-b', 'win-a'])
  expect(folds).toEqual({
    collapsedGroups: ['from:win-b', 'from:win-a'],
    botChatFolds: { [chat('x1')]: 'open', [chat('y1')]: 'folded' }
  })
})
