import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  closeMobileNativeChatTabDraft,
  editMobileNativeChatDraft,
  readMobileNativeChatDraftText
} from '../drafts/mobile-native-chat-draft-store'
import {
  addMobileNativeChatDraftImages,
  mobileNativeChatDraftDestination
} from '../drafts/mobile-native-chat-draft-inputs'
import type { MobileNativeChatSendIntent } from './mobile-native-chat-send'
import { useMobileNativeChatSendAgain } from './use-mobile-native-chat-send-again'
import { useMobileNativeChatSendError } from './use-mobile-native-chat-send-error'

vi.mock('@react-native-async-storage/async-storage', async () => {
  const { createInMemoryAsyncStorage } =
    await import('../../../../test-support/in-memory-async-storage')
  return { default: createInMemoryAsyncStorage() }
})

vi.mock('../../../../platform/haptics/haptics', () => ({ triggerError: () => {} }))

const SCOPE = 'host\0worktree\0tab'
type FollowUp = Parameters<typeof useMobileNativeChatSendAgain>[2]['followUp']
const STEERS: FollowUp = { action: 'steer', offersChoice: true }

// Regression: Try again sent whatever the box held by then, and steered a message that was to queue.
describe('useMobileNativeChatSendAgain', () => {
  let renderer: ReactTestRenderer | null = null
  let again: ReturnType<typeof useMobileNativeChatSendAgain>
  let message: string | null = null
  let sameMessageFails = false
  const sent: { text: string; intent?: MobileNativeChatSendIntent }[] = []

  function Harness({ followUp }: { followUp: FollowUp }) {
    const error = useMobileNativeChatSendError({ scopeKey: SCOPE, showToast: () => {} })
    error.bannerMountedRef.current = true
    const refuse = async (text: string, intent?: MobileNativeChatSendIntent) => {
      sent.push({ text, ...(intent && { intent }) })
      error.show('Message not sent', sameMessageFails ? { sameMessageFails } : undefined)
      return false
    }
    again = useMobileNativeChatSendAgain(refuse, error, { key: SCOPE, followUp, blocked: false })
    message = error.message
    again.sendRef.current = (intent) =>
      void again.send(readMobileNativeChatDraftText(SCOPE), intent)
    return null
  }

  const render = (followUp: FollowUp) =>
    act(() => {
      const element = createElement(Harness, { followUp })
      if (renderer) {
        renderer.update(element)
      } else {
        renderer = create(element)
      }
    })
  const type = (text: string) => act(() => editMobileNativeChatDraft(SCOPE, text))
  const fail = async (text: string, intent?: MobileNativeChatSendIntent) => {
    type(text)
    await act(async () => void (await again.send(text, intent)))
    sent.length = 0
  }

  afterEach(() => {
    act(() => renderer?.unmount())
    renderer = null
    sent.length = 0
    sameMessageFails = false
    closeMobileNativeChatTabDraft(SCOPE)
  })

  it('sends only the message that failed', async () => {
    render(null)
    await fail('Message A')
    const pressed = again.sendAgain
    await act(async () => pressed?.onPress())
    expect(sent).toEqual([{ text: 'Message A' }])

    sent.length = 0
    type('')
    expect(message).toBeNull()
    type('Message B')
    expect(again.sendAgain).toBeUndefined()
    pressed?.onPress()
    expect(sent).toEqual([])
  })

  it('offers nothing for a command that brought its own content, though the box has the same words', async () => {
    render(null)
    await fail('/compact', {
      queued: { id: 'compact', images: [], files: [], skills: [], skillOrigin: null }
    })
    expect(message).toBe('Message not sent')
    expect(again.sendAgain).toBeUndefined()
  })

  it('offers nothing for a message that can only fail again, and says so until it is edited', async () => {
    render(null)
    sameMessageFails = true
    await fail('Far too long')
    expect(message).toBe('Message not sent')
    expect(again.sendAgain).toBeUndefined()

    sameMessageFails = false
    type('Shorter')
    expect(message).toBeNull()
    await fail('Shorter')
    expect(again.sendAgain).toBeDefined()
  })

  it('offers nothing once an attachment was added', async () => {
    render(null)
    await fail('Message A')
    act(() =>
      addMobileNativeChatDraftImages(mobileNativeChatDraftDestination(SCOPE), [
        { path: '/shop/shoe.png', previewUri: 'file:///shoe.png' }
      ])
    )
    expect(again.sendAgain).toBeUndefined()
  })

  it('sends an attachment that failed on its own in a chat nothing was typed in', async () => {
    render(null)
    act(() =>
      addMobileNativeChatDraftImages(mobileNativeChatDraftDestination(SCOPE), [
        { path: '/shop/shoe.png', previewUri: 'file:///shoe.png' }
      ])
    )
    await act(async () => void (await again.send('')))
    sent.length = 0
    await act(async () => again.sendAgain?.onPress())
    expect(sent).toEqual([{ text: '' }])
  })

  it('queues a message that was to queue, whatever the default is by then', async () => {
    render(STEERS)
    await fail('After this, the footer', { alternate: true })
    await act(async () => again.sendAgain?.onPress())
    expect(sent).toEqual([{ text: 'After this, the footer', intent: { alternate: true } }])

    sent.length = 0
    render({ action: 'queue', offersChoice: true })
    await act(async () => again.sendAgain?.onPress())
    expect(sent).toEqual([{ text: 'After this, the footer' }])

    render({ action: 'steer', offersChoice: false })
    expect(again.sendAgain).toBeUndefined()
  })
})
