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

it('keeps an unconfirmed plugin draft when a different slash command landed', () => {
  const landed: NativeChatMessage = {
    id: 'skill-row',
    role: 'user',
    source: 'transcript',
    timestamp: null,
    blocks: [{ type: 'text', text: '/skill hello' }]
  }
  const full = held('/plugin:skill hello')
  const short = held('/skill hello')
  expect(findLandedUnconfirmedSends([landed], [full, short])).toEqual([short])
})
