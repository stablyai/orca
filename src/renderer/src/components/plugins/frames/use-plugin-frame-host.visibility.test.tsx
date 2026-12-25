// @vitest-environment happy-dom
import React, { useRef } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  FRAME_EVENTS,
  PANEL_WATCHDOG_PING_INTERVAL_MS,
  PANEL_WATCHDOG_PONG_TIMEOUT_MS
} from '../../../../../shared/plugins/frames/plugin-frame-bridge'
import { PLUGIN_FRAME_IPC_CHANNEL } from '../../../../../shared/plugins/frames/plugin-frame-guest'
import { pluginRequest } from '../../../../../shared/plugins/frames/plugin-protocol'
import { usePluginFrameHost } from './use-plugin-frame-host'

type Sent = {
  channel: string
  message: { kind?: string; event?: string; error?: { code?: string } }
}

function Harness(props: {
  visible: boolean
  onUnresponsive: () => void
  sent: Sent[]
  onElement: (element: HTMLElement) => void
}): React.JSX.Element {
  const frameRef = useRef<HTMLElement | null>(null)
  usePluginFrameHost({
    surface: 'panel',
    frameRef,
    frameKey: 'plugin:a/p:1',
    sessionToken: 'session',
    frameInstanceId: 'instance',
    onUnresponsive: props.onUnresponsive,
    visible: props.visible
  })
  return (
    <webview
      ref={(element: HTMLElement | null) => {
        if (element) {
          // The guest element's IPC send; recorded instead of reaching a page.
          Object.assign(element, {
            send: (channel: string, message: Sent['message']) =>
              props.sent.push({ channel, message })
          })
          props.onElement(element)
        }
        frameRef.current = element
      }}
    />
  )
}

function guestMessage(channel: string, data: unknown, gesture: number): Event {
  return Object.assign(new Event('ipc-message'), { channel, args: [data, { gesture }] })
}

const pings = (sent: Sent[]): Sent[] =>
  sent.filter((entry) => entry.message.event === FRAME_EVENTS.ping)

let panelAction: ReturnType<typeof vi.fn>

beforeEach(() => {
  panelAction = vi.fn(async () => ({ ok: true, result: { opened: true } }))
  vi.stubGlobal('api', { plugins: { panelAction } })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function mount(visible: boolean): {
  sent: Sent[]
  element: () => HTMLElement
  onUnresponsive: ReturnType<typeof vi.fn>
  setVisible: (visible: boolean) => void
} {
  const sent: Sent[] = []
  const onUnresponsive = vi.fn()
  let element: HTMLElement | null = null
  const onElement = (next: HTMLElement): void => {
    element = next
  }
  const view = render(
    <Harness visible={visible} onUnresponsive={onUnresponsive} sent={sent} onElement={onElement} />
  )
  return {
    sent,
    onUnresponsive,
    element: () => {
      if (!element) {
        throw new Error('no frame element')
      }
      return element
    },
    setVisible: (next) =>
      view.rerender(
        <Harness visible={next} onUnresponsive={onUnresponsive} sent={sent} onElement={onElement} />
      )
  }
}

describe('usePluginFrameHost while its panel is hidden', () => {
  it('stops the watchdog while hidden and pings once as soon as it is shown again', async () => {
    vi.useFakeTimers()
    const frame = mount(true)
    act(() => {
      frame.element().dispatchEvent(new Event('dom-ready'))
    })
    expect(pings(frame.sent)).toHaveLength(1)

    act(() => frame.setVisible(false))
    // A hidden guest's late pong must not suspend it: no deadline and no new pings while hidden.
    act(() => {
      vi.advanceTimersByTime(PANEL_WATCHDOG_PONG_TIMEOUT_MS + PANEL_WATCHDOG_PING_INTERVAL_MS * 3)
    })
    expect(frame.onUnresponsive).not.toHaveBeenCalled()
    expect(pings(frame.sent)).toHaveLength(1)

    act(() => frame.setVisible(true))
    expect(pings(frame.sent)).toHaveLength(2)
    // Still a working watchdog once shown: an unanswered ping suspends the panel.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PANEL_WATCHDOG_PONG_TIMEOUT_MS + 1)
    })
    expect(frame.onUnresponsive).toHaveBeenCalledTimes(1)
  })

  it('never pings a panel that is hidden before its document is ready', () => {
    vi.useFakeTimers()
    const frame = mount(false)
    act(() => {
      frame.element().dispatchEvent(new Event('dom-ready'))
      vi.advanceTimersByTime(PANEL_WATCHDOG_PING_INTERVAL_MS * 2)
    })
    expect(pings(frame.sent)).toHaveLength(0)
    expect(frame.onUnresponsive).not.toHaveBeenCalled()
  })

  it('refuses a user-gesture call from a hidden guest and allows it once shown', async () => {
    const frame = mount(false)
    const request = pluginRequest(1, 'shell.openExternal', { url: 'https://example.com' })
    await act(async () => {
      frame.element().dispatchEvent(guestMessage(PLUGIN_FRAME_IPC_CHANNEL, request, 7))
    })
    expect(panelAction).not.toHaveBeenCalled()
    expect(frame.sent.at(-1)?.message.error?.code).toBe('not_permitted')

    act(() => frame.setVisible(true))
    await act(async () => {
      frame
        .element()
        .dispatchEvent(
          guestMessage(
            PLUGIN_FRAME_IPC_CHANNEL,
            pluginRequest(2, request.method, request.params),
            8
          )
        )
    })
    expect(panelAction).toHaveBeenCalledTimes(1)
  })
})
