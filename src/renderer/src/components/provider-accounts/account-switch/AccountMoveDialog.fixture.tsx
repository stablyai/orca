import { defineFixture } from '../../../component-fixtures/component-fixture'
import AccountMoveDialog from './AccountMoveDialog'

const move = (
  counts: { count: number; liveCount: number; terminalCount: number },
  accountLabel = 'personal@example.test',
  width = 640
) =>
  defineFixture({
    width,
    render: () => (
      <AccountMoveDialog prompt={{ id: 'offer', accountLabel, ...counts, answer: () => {} }} />
    )
  })

export const several = move({ count: 6, liveCount: 3, terminalCount: 3 })
export const oneTerminal = move({ count: 1, liveCount: 1, terminalCount: 1 })
export const chatsOnly = move({ count: 5, liveCount: 3, terminalCount: 0 })
export const stoppedTerminals = move({ count: 3, liveCount: 0, terminalCount: 1 })
export const stoppedChats = move({ count: 120, liveCount: 0, terminalCount: 0 })
export const longNameNarrow = move(
  { count: 120, liveCount: 80, terminalCount: 40 },
  'a.very.long.work.name.for.the.infrastructure.team@subsidiary.example.test',
  320
)
