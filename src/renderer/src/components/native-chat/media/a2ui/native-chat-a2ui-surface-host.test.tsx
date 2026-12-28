// @vitest-environment happy-dom
// The session's surface behind the fence: the release the lifecycle calls lets a remount re-feed
// the fence instead of stranding it, and the owner's latest target — not the one captured at
// processor creation — reaches the composer send path when the session migrates hosts.
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { A2uiWireMessage } from '../../../../../../shared/native-chat/a2ui/native-chat-a2ui-schemas'
import {
  NativeChatVisualOwnerContext,
  type NativeChatVisualOwner
} from '@/lib/agent-session/tab-identity/native-chat-visual-owner'
import { sendStructuredAgentSessionMessage } from '@/lib/agent-session/messaging/structured-delivery/structured-agent-session-message-sender'
import { getA2uiProcessor, releaseA2uiSession } from './native-chat-a2ui-processor-registry'
import { A2uiSurfaceHost } from './A2uiSurfaceHost'

vi.mock(
  '@/lib/agent-session/messaging/structured-delivery/structured-agent-session-message-sender',
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    sendStructuredAgentSessionMessage: vi.fn()
  })
)

const BASIC_CATALOG = 'https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json'

// The basic-catalog surface the fixture proves: a Card with a bound Text and a Button.
const ORDER_SURFACE: A2uiWireMessage = {
  version: '1.0',
  createSurface: {
    surfaceId: 'order_summary',
    catalogId: BASIC_CATALOG,
    components: [
      { id: 'root', component: 'Card', child: 'col' },
      { id: 'col', component: 'Column', children: ['headline', 'confirm_btn'] },
      { id: 'headline', component: 'Text', text: { '@path': '/summaryText' } },
      {
        id: 'confirm_btn',
        component: 'Button',
        child: 'confirm_label',
        action: {
          event: { name: 'confirm_order', context: { orderId: { '@path': '/orderId' } } }
        }
      },
      { id: 'confirm_label', component: 'Text', text: 'Confirm order' }
    ],
    dataModel: { orderId: 'ORD-4821', summaryText: '2 items ready' }
  }
}

// The host receives the fence body: the markdown extension hands it the code element's children.
const SOURCE = JSON.stringify(ORDER_SURFACE)

const REMOUNT_OWNER: NativeChatVisualOwner = {
  target: { kind: 'local' },
  sessionId: 'release-remount-session',
  worktreeId: 'wt-1'
}
const LIVE_OWNER: NativeChatVisualOwner = {
  target: { kind: 'local' },
  sessionId: 'live-once-session',
  worktreeId: 'wt-1'
}
const CLOSURE_OWNER_A: NativeChatVisualOwner = {
  target: { kind: 'local' },
  sessionId: 'closure-session',
  worktreeId: 'wt-1'
}
const CLOSURE_OWNER_B: NativeChatVisualOwner = {
  target: { kind: 'environment', environmentId: 'env-2' },
  sessionId: 'closure-session',
  worktreeId: 'wt-1'
}
const DEDUP_OWNER: NativeChatVisualOwner = {
  target: { kind: 'local' },
  sessionId: 'occurrence-dedup-session',
  worktreeId: 'wt-1'
}

const DELETE_SURFACE: A2uiWireMessage = {
  version: '1.0',
  deleteSurface: { surfaceId: 'order_summary' }
}

function host(owner: NativeChatVisualOwner) {
  return (
    <NativeChatVisualOwnerContext.Provider value={owner}>
      <A2uiSurfaceHost messageId="m1" source={SOURCE} occurrence={0} fallback={null} />
    </NativeChatVisualOwnerContext.Provider>
  )
}

// The surface's button: the basic catalog's Lit element renders a native button inside itself.
const surfaceButton = (container: HTMLElement): Element | null =>
  container.querySelector('a2ui-basic-button button')

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('A2uiSurfaceHost', () => {
  it('release rebuilds the surface on remount, and the live path feeds once', async () => {
    // After the release, the remounted fence re-feeds and the surface renders again.
    const first = render(host(REMOUNT_OWNER))
    await waitFor(() => expect(surfaceButton(first.container)).toBeTruthy())
    const released = getA2uiProcessor('release-remount-session')
    first.unmount()
    releaseA2uiSession('release-remount-session')
    expect(released.getSurfaces().size).toBe(0)

    const second = render(host(REMOUNT_OWNER))
    await waitFor(() => expect(surfaceButton(second.container)).toBeTruthy())
    expect(getA2uiProcessor('release-remount-session').getSurfaces().has('order_summary')).toBe(
      true
    )

    // The live path feeds once: a remount without release does not re-feed.
    const live = render(host(LIVE_OWNER))
    await waitFor(() => expect(surfaceButton(live.container)).toBeTruthy())
    const processor = getA2uiProcessor('live-once-session')
    const feed = vi.spyOn(processor, 'processMessagesWithErrors')
    live.unmount()
    const liveSecond = render(host(LIVE_OWNER))
    await waitFor(() => expect(surfaceButton(liveSecond.container)).toBeTruthy())
    expect(feed).not.toHaveBeenCalled()
    expect(processor.getSurfaces().has('order_summary')).toBe(true)

    // The control: the guard protects the feed, so a double feed is what would throw.
    const errors = processor.processMessagesWithErrors([ORDER_SURFACE, ORDER_SURFACE])
    expect(errors.some((error) => /already exists/.test(error.error.message))).toBe(true)
  })

  it('an action after the owner moves hosts reaches the latest target', async () => {
    const { container, rerender } = render(host(CLOSURE_OWNER_A))
    await waitFor(() => expect(surfaceButton(container)).toBeTruthy())
    rerender(host(CLOSURE_OWNER_B))
    fireEvent.click(surfaceButton(container)!)
    expect(sendStructuredAgentSessionMessage).toHaveBeenCalledTimes(1)
    const call = vi.mocked(sendStructuredAgentSessionMessage).mock.calls[0]![0]
    expect(call).toMatchObject({
      sessionId: 'closure-session',
      target: CLOSURE_OWNER_B.target,
      delivery: 'queue-if-active'
    })
    expect(call.text).toContain('"name":"confirm_order"')
  })

  it('feeds an identical create fence again at its own occurrence', async () => {
    // One message, three fences: create, delete, and the same create again. The claim key
    // carries the fence's line, so the third create is a different source from the first and
    // the recreated surface survives; a payload-only key would deduplicate it away.
    render(
      <NativeChatVisualOwnerContext.Provider value={DEDUP_OWNER}>
        <A2uiSurfaceHost messageId="m1" source={SOURCE} occurrence={0} fallback={null} />
        <A2uiSurfaceHost
          messageId="m1"
          source={JSON.stringify(DELETE_SURFACE)}
          occurrence={1}
          fallback={null}
        />
        <A2uiSurfaceHost messageId="m1" source={SOURCE} occurrence={2} fallback={null} />
      </NativeChatVisualOwnerContext.Provider>
    )
    await waitFor(() =>
      expect(getA2uiProcessor('occurrence-dedup-session').getSurfaces().has('order_summary')).toBe(
        true
      )
    )
  })
})
