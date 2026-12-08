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
import { pluginEvent, pluginRequest } from '../../../../../shared/plugins/frames/plugin-protocol'
import { PANEL_HIDDEN_WATCHDOG_TIMING } from '../../right-sidebar/plugin-panels/health/plugin-panel-watchdog'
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

/** The page's pong to the ping with this id. */
function answer(frame: { element: () => HTMLElement }, pingId: number): void {
  const pong = pluginEvent(FRAME_EVENTS.pong, pingId)
  act(() => {
    frame.element().dispatchEvent(guestMessage(PLUGIN_FRAME_IPC_CHANNEL, pong, 0))
  })
}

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
  it('switches to the slow heartbeat while hidden and pings at once when shown again', () => {
    vi.useFakeTimers()
    const frame = mount(true)
    act(() => {
      frame.element().dispatchEvent(new Event('dom-ready'))
    })
    answer(frame, 0)
    expect(pings(frame.sent)).toHaveLength(1)

    act(() => frame.setVisible(false))
    // Hiding restarts the watchdog on the hidden timing, which pings at once.
    expect(pings(frame.sent)).toHaveLength(2)
    answer(frame, 1)
    // No visible-rate pings or deadlines while hidden: a slow pong is not a hang.
    act(() => {
      vi.advanceTimersByTime(PANEL_HIDDEN_WATCHDOG_TIMING.pingIntervalMs - 1)
    })
    expect(pings(frame.sent)).toHaveLength(2)
    expect(frame.onUnresponsive).not.toHaveBeenCalled()

    act(() => frame.setVisible(true))
    expect(pings(frame.sent)).toHaveLength(3)
    // Still a working watchdog once shown: an unanswered ping suspends the panel.
    act(() => {
      vi.advanceTimersByTime(PANEL_WATCHDOG_PONG_TIMEOUT_MS)
    })
    expect(frame.onUnresponsive).toHaveBeenCalledTimes(1)
  })

  it('gives a hidden page the longer deadline before calling it unresponsive', () => {
    vi.useFakeTimers()
    const frame = mount(false)
    act(() => {
      frame.element().dispatchEvent(new Event('dom-ready'))
    })
    expect(pings(frame.sent)).toHaveLength(1)
    act(() => {
      vi.advanceTimersByTime(
        Math.max(PANEL_WATCHDOG_PONG_TIMEOUT_MS, PANEL_WATCHDOG_PING_INTERVAL_MS) + 1
      )
    })
    expect(frame.onUnresponsive).not.toHaveBeenCalled()
    act(() => {
      vi.advanceTimersByTime(PANEL_HIDDEN_WATCHDOG_TIMING.pongTimeoutMs)
    })
    expect(frame.onUnresponsive).toHaveBeenCalledTimes(1)
  })

  it('keeps a hidden page that answers its heartbeat', () => {
    vi.useFakeTimers()
    const frame = mount(false)
    act(() => {
      frame.element().dispatchEvent(new Event('dom-ready'))
    })
    for (let beat = 0; beat < 3; beat += 1) {
      answer(frame, beat)
      act(() => {
        vi.advanceTimersByTime(PANEL_HIDDEN_WATCHDOG_TIMING.pingIntervalMs)
      })
    }
    expect(pings(frame.sent)).toHaveLength(4)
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
