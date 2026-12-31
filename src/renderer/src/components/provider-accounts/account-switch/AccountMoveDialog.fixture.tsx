import { defineFixture } from '../../../component-fixtures/component-fixture'
import AccountMoveDialog from './AccountMoveDialog'

const move = (
  counts: { count: number; workingCount: number; terminalCount: number },
  accountLabel = 'personal@example.test',
  width = 640
) =>
  defineFixture({
    width,
    render: () => (
      <AccountMoveDialog prompt={{ id: 'offer', accountLabel, ...counts, answer: () => {} }} />
    )
  })

export const several = move({ count: 5, workingCount: 2, terminalCount: 3 })
export const oneTerminal = move({ count: 1, workingCount: 1, terminalCount: 1 })
export const chatsOnly = move({ count: 5, workingCount: 3, terminalCount: 0 })
export const idleTerminals = move({ count: 3, workingCount: 0, terminalCount: 1 })
export const idleChats = move({ count: 120, workingCount: 0, terminalCount: 0 })
export const longNameNarrow = move(
  { count: 120, workingCount: 80, terminalCount: 40 },
  'a.very.long.work.name.for.the.infrastructure.team@subsidiary.example.test',
  320
)
