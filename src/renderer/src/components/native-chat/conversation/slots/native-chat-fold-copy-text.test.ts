// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { nativeChatSlotCopyText } from '../../messages/actions/native-chat-message-copy-text'
import { nativeChatSlotPublishesHeadId } from './native-chat-transcript-slot-selection'
import type {
  NativeChatMessageSlot,
  NativeChatTranscriptSlot
} from './native-chat-transcript-slots'

const head: NativeChatMessage = {
  id: 'head',
  role: 'user',
  source: 'transcript',
  timestamp: null,
  blocks: [{ type: 'text', text: 'head words' }]
}

const member: NativeChatMessage = {
  ...head,
  id: 'folded-member',
  blocks: [{ type: 'text', text: 'member words' }]
}

const fold: NativeChatMessageSlot = {
  kind: 'message',
  message: head,
  updates: [head, member],
  turnKey: undefined,
  activeTurnIsWorking: false,
  trailingRun: false,
  receipt: undefined,
  status: undefined,
  folded: false,
  drawsMessage: true,
  turnFolds: false,
  turnDiff: undefined,
  estimatedHeight: 24
}

const plain: NativeChatMessageSlot = { ...fold, updates: undefined }

const subagent: NativeChatTranscriptSlot = {
  kind: 'subagent',
  agentId: 'a',
  turnKey: undefined,
  entry: undefined,
  estimatedHeight: 24
}

it('resolves copy text for a folded member by id', () => {
  expect(nativeChatSlotCopyText([fold], 'folded-member')).toBe('member words')
})

it('resolves copy text for the fold head id', () => {
  expect(nativeChatSlotCopyText([fold], 'head')).toBe('head words')
})

it('returns null when no drawn slot matches the message id', () => {
  expect(nativeChatSlotCopyText([plain], 'unknown')).toBeNull()
})

it('suppresses the outer head message id only on fold slots', () => {
  expect(nativeChatSlotPublishesHeadId(fold)).toBe(false)
  expect(nativeChatSlotPublishesHeadId(plain)).toBe(true)
  expect(nativeChatSlotPublishesHeadId(subagent)).toBe(true)
})
