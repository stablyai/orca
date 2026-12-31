import { describe, expect, it } from 'vitest'
import {
  closeMobileNativeChatEditInputs,
  readMobileNativeChatDraftInputs
} from './mobile-native-chat-draft-inputs'
import {
  addMobileNativeChatDraftAnnotation,
  consumeMobileNativeChatDraftAnnotations,
  restoreMobileNativeChatDraftAnnotations
} from '../annotations/mobile-native-chat-draft-annotations'

describe('scoped draft annotations', () => {
  it('isolates annotations per scope, consumes by revision, and preserves them when closing an edit session', () => {
    const first = addMobileNativeChatDraftAnnotation('chat', {
      quote: 'first passage',
      comment: 'first note',
      now: 100
    })
    const second = addMobileNativeChatDraftAnnotation('chat', {
      quote: 'second passage',
      comment: 'second note',
      now: 200
    })
    expect(first).not.toBeNull()
    expect(second).not.toBeNull()
    expect(readMobileNativeChatDraftInputs('edit-a').annotations).toHaveLength(0)

    closeMobileNativeChatEditInputs('edit-a', 'chat')
    expect(readMobileNativeChatDraftInputs('chat').annotations).toEqual([first, second])

    consumeMobileNativeChatDraftAnnotations('chat', [first!])
    expect(readMobileNativeChatDraftInputs('chat').annotations).toEqual([second])

    restoreMobileNativeChatDraftAnnotations('chat', [first!, second!])
    expect(readMobileNativeChatDraftInputs('chat').annotations).toEqual([first, second])
  })
})
