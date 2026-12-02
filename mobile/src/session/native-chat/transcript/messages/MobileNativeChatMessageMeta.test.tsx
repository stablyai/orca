// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { MobileNativeChatMessageMeta } from './MobileNativeChatMessageMeta'

vi.mock('react-native', () => vi.importActual('react-native-web'))
vi.mock('../../../../components/code-presentation/MobileSourceCopyButton', () => ({
  MobileSourceCopyButton: (props: { text: string; accessibilityLabel: string }) =>
    createElement('CopyButton', props)
}))
vi.mock('../message-actions/MobileNativeChatRewindButton', () => ({
  MobileNativeChatRewindButton: (props: { itemId: string }) => createElement('RewindButton', props)
}))
vi.mock('../message-actions/MobileNativeChatResponseActions', () => ({
  MobileNativeChatResponseActions: () => createElement('ResponseActions')
}))
vi.mock('../../../../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback: string) => fallback
}))

let renderer: ReactTestRenderer | null = null

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
})

function userMessage(blocks: NativeChatMessage['blocks']): NativeChatMessage {
  return { id: 'user-1', role: 'user', blocks, timestamp: 1, source: 'transcript' }
}

function renderMeta(message: NativeChatMessage, rewindable?: true): ReactTestRenderer {
  act(() => {
    renderer = create(createElement(MobileNativeChatMessageMeta, { message, rewindable }))
  })
  return renderer!
}

/** The meta's controls in drawn order: the last one sits on the bubble's edge. */
function controls(tree: ReactTestRenderer): string[] {
  return tree.root
    .findAll((node) => {
      const type: unknown = node.type
      return type === 'CopyButton' || type === 'RewindButton'
    })
    .map((node) => String(node.type))
}

describe('MobileNativeChatMessageMeta on your own message', () => {
  it('offers Copy with the sent words, after Rewind', () => {
    const tree = renderMeta(userMessage([{ type: 'text', text: 'Fix the login bug' }]), true)
    expect(controls(tree)).toEqual(['RewindButton', 'CopyButton'])
    const [copy] = tree.root.findAll((node) => String(node.type) === 'CopyButton')
    expect(copy.props.text).toBe('Fix the login bug')
    expect(copy.props.accessibilityLabel).toBe('Copy message')
  })

  it('offers Copy while the chat cannot rewind to the message', () => {
    const tree = renderMeta(userMessage([{ type: 'text', text: 'Run the tests' }]))
    expect(controls(tree)).toEqual(['CopyButton'])
  })

  it('offers no Copy for an image-only message', () => {
    const blank = userMessage([{ type: 'image-ref', path: '/tmp/shot.png' }])
    expect(controls(renderMeta(blank, true))).toEqual(['RewindButton'])
    act(() => renderer?.unmount())
    expect(renderMeta(blank).toJSON()).toBeNull()
  })
})
