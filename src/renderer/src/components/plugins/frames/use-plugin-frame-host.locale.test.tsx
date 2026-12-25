// @vitest-environment happy-dom
import React, { useRef } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FRAME_EVENTS } from '../../../../../shared/plugins/frames/plugin-frame-bridge'
import { PLUGIN_FRAME_IPC_CHANNEL } from '../../../../../shared/plugins/frames/plugin-frame-guest'
import {
  pluginEvent,
  PLUGIN_PROTOCOL_VERSION
} from '../../../../../shared/plugins/frames/plugin-protocol'
import { i18n, setRendererPluginLanguagePacks } from '@/i18n/i18n'
import { usePluginFrameHost } from './use-plugin-frame-host'

type SentMessage = {
  kind?: string
  event?: string
  payload?: { locale?: string }
}

type Sent = {
  channel: string
  message: SentMessage
}

function Harness(props: {
  surface: 'panel' | 'editor'
  visible: boolean
  sent: Sent[]
  onElement: (element: HTMLElement) => void
}): React.JSX.Element {
  const frameRef = useRef<HTMLElement | null>(null)
  usePluginFrameHost({
    surface: props.surface,
    frameRef,
    frameKey: `plugin:acme/${props.surface}:1`,
    sessionToken: 'session',
    onUnresponsive: () => {},
    visible: props.visible
  })
  return (
    <webview
      ref={(element: HTMLElement | null) => {
        if (element) {
          Object.assign(element, {
            send: (channel: string, message: SentMessage) => props.sent.push({ channel, message })
          })
          props.onElement(element)
        }
        frameRef.current = element
      }}
    />
  )
}

function guestEvent(data: unknown): Event {
  return Object.assign(new Event('ipc-message'), {
    channel: PLUGIN_FRAME_IPC_CHANNEL,
    args: [data, { gesture: 0 }]
  })
}

const localeEvents = (sent: Sent[]): SentMessage[] =>
  sent
    .filter((entry) => entry.message.kind === 'evt' && entry.message.event === 'locale')
    .map((entry) => entry.message)

function mountFrame(options: { surface?: 'panel' | 'editor'; visible?: boolean } = {}) {
  const sent: Sent[] = []
  let element: HTMLElement | null = null
  render(
    <Harness
      surface={options.surface ?? 'panel'}
      visible={options.visible ?? true}
      sent={sent}
      onElement={(next) => {
        element = next
      }}
    />
  )
  const getElement = (): HTMLElement => {
    if (!element) {
      throw new Error('missing frame element')
    }
    return element
  }
  act(() => {
    getElement().dispatchEvent(
      guestEvent(pluginEvent(FRAME_EVENTS.ready, { protocol: PLUGIN_PROTOCOL_VERSION }))
    )
  })
  return { sent, element: getElement }
}

beforeEach(async () => {
  vi.stubGlobal('api', { plugins: {} })
  setRendererPluginLanguagePacks([])
  await i18n.changeLanguage('en')
})

afterEach(async () => {
  cleanup()
  setRendererPluginLanguagePacks([])
  await i18n.changeLanguage('en')
  vi.unstubAllGlobals()
})

describe('usePluginFrameHost locale sync', () => {
  it('pushes UI locale changes in place without remounting and skips unchanged locales', async () => {
    const frame = mountFrame({ surface: 'panel', visible: true })
    const initialElement = frame.element()
    expect(
      frame.sent.find((entry) => entry.message.event === FRAME_EVENTS.hello)?.message.payload
        ?.locale
    ).toBe('en')
    expect(localeEvents(frame.sent)).toEqual([])

    await act(async () => {
      await i18n.changeLanguage('ja')
    })
    expect(frame.element()).toBe(initialElement)
    expect(localeEvents(frame.sent).map((msg) => msg.payload)).toEqual([{ locale: 'ja' }])

    // Resource updates or re-selecting the active locale must not push duplicate locale events.
    await act(async () => {
      i18n.addResourceBundle('ja', 'translation', { 'test.key': 'テスト' }, true, true)
      await i18n.changeLanguage('ja')
    })
    expect(localeEvents(frame.sent)).toHaveLength(1)
  })

  it('pushes the declared BCP-47 tag when switching to a plugin language pack', async () => {
    const frame = mountFrame({ surface: 'panel', visible: true })
    await act(async () => {
      setRendererPluginLanguagePacks([
        {
          id: 'plugin:acme/pt-BR',
          pluginKey: 'acme',
          locale: 'pt-BR',
          resourceLanguage: 'pt-BR-x-orca-acme',
          catalog: { 'app.title': 'Orca' }
        }
      ])
      await i18n.changeLanguage('pt-BR-x-orca-acme')
    })
    expect(localeEvents(frame.sent).map((msg) => msg.payload)).toEqual([{ locale: 'pt-BR' }])
  })

  it('pushes locale updates to custom editor frames and hidden kept frames', async () => {
    const editor = mountFrame({ surface: 'editor', visible: true })
    const hiddenKept = mountFrame({ surface: 'panel', visible: false })

    await act(async () => {
      await i18n.changeLanguage('zh')
    })

    expect(localeEvents(editor.sent).map((msg) => msg.payload)).toEqual([{ locale: 'zh' }])
    expect(localeEvents(hiddenKept.sent).map((msg) => msg.payload)).toEqual([{ locale: 'zh' }])
  })
})
