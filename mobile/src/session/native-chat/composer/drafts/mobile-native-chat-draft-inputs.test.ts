import { beforeEach, describe, expect, it } from 'vitest'
import {
  closeMobileNativeChatEditInputs,
  mobileNativeChatDraftDestination,
  readMobileNativeChatDraftInputs,
  updateMobileNativeChatDraftInputs
} from './mobile-native-chat-draft-inputs'
import {
  addMobileNativeChatDraftAnnotation,
  consumeMobileNativeChatDraftAnnotations,
  restoreMobileNativeChatDraftAnnotations
} from '../annotations/mobile-native-chat-draft-annotations'

const chip = (id: string) => ({ id, path: id, previewUri: id })

function fill(scope: string, count: number): void {
  updateMobileNativeChatDraftInputs(scope, (current) => ({
    ...current,
    images: Array.from({ length: count }, (_, index) => chip(`${scope}-${index}`))
  }))
}

beforeEach(() => {
  for (const scope of ['edit-a', 'edit-b', 'chat']) {
    closeMobileNativeChatEditInputs(scope, undefined, [], true)
  }
})

describe('a draft destination that is moved while an upload runs', () => {
  it('counts the images already in the draft the upload will land in', () => {
    const destination = mobileNativeChatDraftDestination('edit-a')
    fill('edit-a', 1)
    fill('chat', 19)

    closeMobileNativeChatEditInputs('edit-a', 'chat')
    updateMobileNativeChatDraftInputs(destination, (current) => ({
      ...current,
      images: [...current.images, chip('uploaded')]
    }))

    expect(destination.scope).toBe('chat')
    expect(readMobileNativeChatDraftInputs(destination.scope).images).toHaveLength(21)
    expect(readMobileNativeChatDraftInputs('edit-a').images).toHaveLength(0)
  })

  it('keeps a connected upload in its own draft when nothing moved it', () => {
    const destination = mobileNativeChatDraftDestination('edit-b')
    fill('edit-b', 3)
    fill('chat', 19)

    expect(destination.scope).toBe('edit-b')
    expect(readMobileNativeChatDraftInputs(destination.scope).images).toHaveLength(3)
  })
})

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
