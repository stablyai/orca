// @vitest-environment happy-dom
import React, { useRef } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
