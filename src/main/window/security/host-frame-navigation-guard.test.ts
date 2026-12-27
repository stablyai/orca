import { describe, expect, it } from 'vitest'
import { NATIVE_CHAT_VISUAL_FRAME_NAME_PREFIX } from '../../../shared/native-chat/visuals/native-chat-visual-shell'
import { HostFrameNavigationRegistry } from './host-frame-navigation-guard'

type FakeFrame = {
  frameTreeNodeId: number
  name: string
  isDestroyed: () => boolean
  parent: FakeFrame | null
}

function makeFrame(id: number, name: string, parent: FakeFrame | null = null): FakeFrame {
  return {
    frameTreeNodeId: id,
    name,
    isDestroyed: () => false,
    parent
  }
}

describe('HostFrameNavigationRegistry', () => {
  it('allows only the initial about:srcdoc on a registered chat visual and blocks nested child about:srcdoc frames, including prefix-spoofing children', () => {
    const registry = new HostFrameNavigationRegistry()
    const visualFrame = makeFrame(1, `${NATIVE_CHAT_VISUAL_FRAME_NAME_PREFIX}chan-1`)
    registry.register(visualFrame)

    // Initial srcdoc commit is permitted once.
    expect(registry.shouldBlock(visualFrame, null, 'about:srcdoc')).toBe(false)
    // Subsequent navigations on the visual frame itself are blocked.
    expect(registry.shouldBlock(visualFrame, visualFrame, 'about:srcdoc')).toBe(true)
    expect(registry.shouldBlock(visualFrame, visualFrame, 'https://example.com')).toBe(true)

    // Unnamed nested <iframe srcdoc> created inside the visual is blocked whether initiator is present or omitted.
    const childSrcdoc = makeFrame(2, '', visualFrame)
    const grandChildSrcdoc = makeFrame(3, '', childSrcdoc)
    expect(registry.shouldBlock(childSrcdoc, visualFrame, 'about:srcdoc')).toBe(true)
    expect(registry.shouldBlock(childSrcdoc, null, 'about:srcdoc')).toBe(true)
    expect(registry.shouldBlock(grandChildSrcdoc, null, 'about:srcdoc')).toBe(true)

    // A nested child spoofing the visual frame name prefix cannot register or claim an initial about:srcdoc pass.
    const spoofedChild = makeFrame(5, `${NATIVE_CHAT_VISUAL_FRAME_NAME_PREFIX}spoof`, visualFrame)
    registry.register(spoofedChild)
    expect(registry.shouldBlock(spoofedChild, visualFrame, 'about:srcdoc')).toBe(true)
    expect(registry.shouldBlock(spoofedChild, null, 'about:srcdoc')).toBe(true)

    // Unrelated frames outside registered visual/plugin trees are unaffected.
    const unrelated = makeFrame(4, 'other-frame', null)
    expect(registry.shouldBlock(unrelated, null, 'https://example.com')).toBe(false)
  })
})
