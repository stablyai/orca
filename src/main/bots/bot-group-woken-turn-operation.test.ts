import { expect, it } from 'vitest'
import { botGroupTurnChain } from '../../shared/bots/groups/bot-group-turn-chain.test-fixture'
import { wokenTurnOperation } from './bot-group-peer-requests'

/** A journal of these turns read by its newest turns, recording each read's size. */
function newestTurnReads(openers: readonly (string | null)[]) {
  const chain = botGroupTurnChain(openers)
  const sizes: (number | undefined)[] = []
  const operationWindow = async ({ latestTurns }: { latestTurns?: number }) => {
    sizes.push(latestTurns)
    const turns = chain.items.filter((item) => item.body.kind === 'turn')
    const complete = latestTurns === undefined || latestTurns >= turns.length
    const first = complete ? chain.items[0] : turns.at(-(latestTurns ?? 0))
    return {
      snapshot: {
        sessionId: 'member',
        cursor: { epoch: 'epoch', sequence: chain.items.length },
        items: chain.items.filter((item) => item.sequence >= (first?.sequence ?? 0)),
        submissions: chain.submissions
      },
      complete
    }
  }
  return { reads: { operationWindow }, sizes }
}

it('widens past the newest 8 turns to the room turn a long run of wakes follows', async () => {
  const { reads, sizes } = newestTurnReads(['room', ...Array.from({ length: 10 }, () => null)])
  expect(await wokenTurnOperation(reads, 'turn-10')).toBe('room')
  expect(sizes).toEqual([8, 32])
})

it('stops widening once a partial read of the newest turns lacks the live one', async () => {
  const { reads, sizes } = newestTurnReads(['room', ...Array.from({ length: 10 }, () => null)])
  expect(await wokenTurnOperation(reads, 'turn-gone')).toBeNull()
  expect(sizes).toEqual([8])
})

it('finds nothing in a whole chat no message opened a turn of', async () => {
  const { reads, sizes } = newestTurnReads([null, null, null])
  expect(await wokenTurnOperation(reads, 'turn-2')).toBeNull()
  expect(sizes).toEqual([8])
})
