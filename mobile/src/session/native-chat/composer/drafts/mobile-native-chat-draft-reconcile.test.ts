import { expect, it } from 'vitest'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import {
  findLandedUnconfirmedSends,
  type UnconfirmedSend
} from './mobile-native-chat-draft-reconcile'

const held = (text: string): UnconfirmedSend => ({
  draftKey: 'draft',
  pendingKey: null,
  text,
  normalizedText: text,
  baselineTailMessageId: null,
  deadline: null
})

// A delivered send that never confirms is handed back to the composer, inviting a duplicate.
it('confirms one held plugin skill send per surfaced skill row, by either name', () => {
  const landed: NativeChatMessage = {
    id: 'skill-row',
    role: 'user',
    source: 'transcript',
    timestamp: null,
    blocks: [{ type: 'text', text: '/skill hello' }]
  }
  const full = held('/plugin:skill hello')
  const short = held('/skill hello')
  expect(findLandedUnconfirmedSends([landed], [full])).toEqual([full])
  expect(findLandedUnconfirmedSends([landed], [short, full])).toEqual([short])
})
