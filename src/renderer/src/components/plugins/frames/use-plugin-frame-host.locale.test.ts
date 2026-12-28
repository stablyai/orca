// @vitest-environment happy-dom
import React, { useRef } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FRAME_EVENTS } from '#shared/plugins/frames/plugin-frame-bridge'
import { PLUGIN_FRAME_IPC_CHANNEL } from '#shared/plugins/frames/plugin-frame-guest'
import { pluginEvent, PLUGIN_PROTOCOL_VERSION } from '#shared/plugins/frames/plugin-protocol'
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
  frameKey: string | null
  visible: boolean
  sent: Sent[]
  onElement: (element: HTMLElement) => void
}): React.JSX.Element {
  const frameRef = useRef<HTMLElement | null>(null)
  usePluginFrameHost({
    surface: props.surface,
    frameRef,
    frameKey: props.frameKey,
    sessionToken: 'session',
    onUnresponsive: () => {},
    visible: props.visible
  })
  return React.createElement('webview', {
    ref: (element: HTMLElement | null) => {
      if (element) {
        Object.assign(element, {
          send: (channel: string, message: SentMessage) => props.sent.push({ channel, message })
        })
        props.onElement(element)
      }
      frameRef.current = element
    }
  })
}

function guestEvent(data: unknown): Event {
  return Object.assign(new Event('ipc-message'), {
    channel: PLUGIN_FRAME_IPC_CHANNEL,
    args: [data, { gesture: 0 }]
  })
}

const localeEvents = (sent: Sent[]): SentMessage[] =>
  sent
    .filter((entry) => entry.message.kind === 'evt' && entry.message.event === FRAME_EVENTS.locale)
    .map((entry) => entry.message)

const helloEvents = (sent: Sent[]): SentMessage[] =>
  sent
    .filter((entry) => entry.message.kind === 'evt' && entry.message.event === FRAME_EVENTS.hello)
    .map((entry) => entry.message)

function mountFrame(
  options: {
    surface?: 'panel' | 'editor'
    visible?: boolean
    frameKey?: string | null
    sendReady?: boolean
  } = {}
) {
  const sent: Sent[] = []
  let element: HTMLElement | null = null
  const surface = options.surface ?? 'panel'
  const visible = options.visible ?? true
  const initialFrameKey =
    options.frameKey !== undefined ? options.frameKey : `plugin:acme/${surface}:1`
  const onElement = (next: HTMLElement): void => {
    element = next
  }
  const view = render(
    React.createElement(Harness, {
      surface,
      frameKey: initialFrameKey,
      visible,
      sent,
      onElement
    })
  )
  const getElement = (): HTMLElement => {
    if (!element) {
      throw new Error('missing frame element')
    }
    return element
  }
  const dispatchReady = (): void => {
    act(() => {
      getElement().dispatchEvent(
        guestEvent(pluginEvent(FRAME_EVENTS.ready, { protocol: PLUGIN_PROTOCOL_VERSION }))
      )
    })
  }
  if (options.sendReady !== false) {
    dispatchReady()
  }
  return {
    sent,
    element: getElement,
    dispatchReady,
    setFrameKey: (nextFrameKey: string | null) =>
      view.rerender(
        React.createElement(Harness, {
          surface,
          frameKey: nextFrameKey,
          visible,
          sent,
          onElement
        })
      )
  }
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
    expect(helloEvents(frame.sent)[0]?.payload?.locale).toBe('en')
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

  it('holds live locale pushes until hello and resets the gate when frameKey changes', async () => {
    const frame = mountFrame({ surface: 'panel', sendReady: false })

    // Locale changes before ready/hello must not emit a duplicate pre-handshake locale event.
    await act(async () => {
      await i18n.changeLanguage('ja')
    })
    expect(localeEvents(frame.sent)).toEqual([])

    frame.dispatchReady()
    expect(helloEvents(frame.sent).map((msg) => msg.payload?.locale)).toEqual(['ja'])
    expect(localeEvents(frame.sent)).toEqual([])

    await act(async () => {
      await i18n.changeLanguage('de')
    })
    expect(localeEvents(frame.sent).map((msg) => msg.payload)).toEqual([{ locale: 'de' }])

    // Switching frameKey resets the gate until the new frame document completes ready/hello.
    act(() => {
      frame.setFrameKey('plugin:acme/panel:2')
    })
    await act(async () => {
      await i18n.changeLanguage('fr')
    })
    expect(localeEvents(frame.sent).map((msg) => msg.payload)).toEqual([{ locale: 'de' }])

    frame.dispatchReady()
    expect(helloEvents(frame.sent).map((msg) => msg.payload?.locale)).toEqual(['ja', 'fr'])

    await act(async () => {
      await i18n.changeLanguage('es')
    })
    expect(localeEvents(frame.sent).map((msg) => msg.payload)).toEqual([
      { locale: 'de' },
      { locale: 'es' }
    ])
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
          coverage: 100,
          catalog: { 'app.title': 'Orca' }
        }
      ])
      await i18n.changeLanguage('pt-BR-x-orca-acme')
    })
    expect(localeEvents(frame.sent).map((msg) => msg.payload)).toEqual([{ locale: 'pt-BR' }])
  })

  it('delivers non-Intl plugin language pack tags in hello and live locale switches', async () => {
    const tlhResource = 'en-x-orca-acme-tlh'
    setRendererPluginLanguagePacks([
      {
        id: 'plugin:acme/tlh',
        pluginKey: 'acme',
        locale: 'tlh',
        resourceLanguage: tlhResource,
        coverage: 100,
        catalog: { 'app.title': 'Orca' }
      }
    ])

    const frame = mountFrame({ surface: 'panel', visible: true })
    await act(async () => {
      await i18n.changeLanguage(tlhResource)
    })
    expect(localeEvents(frame.sent).map((msg) => msg.payload)).toEqual([{ locale: 'tlh' }])

    // Fresh frame mounted while the non-Intl pack is active receives the declared tag in hello.
    const mountedWhileTlh = mountFrame({ surface: 'panel', visible: true })
    expect(helloEvents(mountedWhileTlh.sent)[0]?.payload?.locale).toBe('tlh')

    await act(async () => {
      await i18n.changeLanguage('fr')
    })
    await act(async () => {
      await i18n.changeLanguage(tlhResource)
    })
    expect(localeEvents(frame.sent).map((msg) => msg.payload)).toEqual([
      { locale: 'tlh' },
      { locale: 'fr' },
      { locale: 'tlh' }
    ])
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
