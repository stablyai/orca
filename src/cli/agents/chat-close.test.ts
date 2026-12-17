import { expect, it } from 'vitest'
import { parseChatCloseSessionIds } from './chat'

const A = '3540ecf3-47c3-4876-b825-81bf5d6b3595'
const B = '0d6f3f0e-6b0d-4b8e-9d4c-3f2a1b0c9d8e'

it('strips the orca_session_id prefix, trims, and dedupes ids', () => {
  expect(parseChatCloseSessionIds(`orca_session_id:${A}, ${B},${A},`)).toEqual([A, B])
})

it('returns no ids for an empty list', () => {
  expect(parseChatCloseSessionIds(',,')).toEqual([])
})
