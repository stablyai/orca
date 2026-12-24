import React, { useEffect } from 'react'
import { useAppStore } from '@/store'
import { i18n, loadRendererUiLanguage } from '@/i18n/i18n'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { RIGHT_SIDEBAR_MIN_WIDTH } from '../../right-sidebar/layout/right-sidebar-width'
import { openBotConnectorPage } from '../bot-connector-page'
import { base, clickWhenShown, Panel, settle, stub } from '../bot-connectors-host-fixture'
import { refreshGoogle } from './google-connect-client'

// The Google page's Accounts card with one account signed out by Google, in the bot sidebar.
const ready = (service: string) => ({ service, state: 'ready' })
const google = {
  client: null,
  accounts: [
    {
      email: 'morgan.rivera@northwind.example',
      status: 'reconnect',
      services: [ready('gmail'), ready('calendar')],
      connectedAt: 1
    },
    {
      email: 'morgan@northwind.example',
      status: 'connected',
      services: [ready('gmail'), ready('drive')],
      connectedAt: 2
    }
  ],
  defaultAccount: 'morgan@northwind.example',
  bots: []
}

function host(): void {
  stub({ linearLinked: false, composio: false })
  const call = window.api.runtime.call
  Reflect.set(window.api, 'runtime', {
    ...window.api.runtime,
    call: (request: Parameters<typeof call>[0]) =>
      request.method === 'google.status'
        ? Promise.resolve({ ok: true, result: google })
        : call(request)
  })
  // The page stays warm between fixtures; each starts on the list.
  openBotConnectorPage(null)
  void refreshGoogle({ kind: 'local' })
}

let undoSpeak: (() => void) | null = null

async function speak(language: 'de' | 'en'): Promise<void> {
  undoSpeak?.()
  const uiLanguage = useAppStore.getState().settings?.uiLanguage
  const previous = i18n.language
  useAppStore.setState((state) => ({
    settings: state.settings && { ...state.settings, uiLanguage: language }
  }))
  await i18n.changeLanguage(await loadRendererUiLanguage(language))
  undoSpeak = () => {
    undoSpeak = null
    useAppStore.setState((state) => ({
      settings:
        state.settings &&
        (uiLanguage === undefined ? state.settings : { ...state.settings, uiLanguage })
    }))
    void i18n.changeLanguage(previous)
  }
}

/** Puts the language back when the explorer moves on. */
function Spoken({ children }: { children: React.ReactNode }): React.JSX.Element {
  useEffect(() => () => undoSpeak?.(), [])
  return <>{children}</>
}

/** Throws when the signed-out line or its Reconnect spills past the card. */
function assertInsideCard(frame: HTMLElement, reconnect: string): void {
  const button = [...frame.querySelectorAll<HTMLButtonElement>('dd button')].find(
    (candidate) => candidate.textContent?.trim() === reconnect
  )
  const card = button?.closest('dl')?.parentElement
  if (!button || !card) {
    throw new Error(`No ${reconnect} in the Accounts card`)
  }
  const edge = card.getBoundingClientRect().right
  const line = button.parentElement
  for (const element of [button, line]) {
    if (element && element.getBoundingClientRect().right > edge + 0.5) {
      throw new Error(`${reconnect} line spills past the Accounts card`)
    }
  }
  if (line && line.scrollWidth > line.clientWidth + 1) {
    throw new Error('The signed-out line is clipped')
  }
}

function accountsCard(language: 'de' | 'en', width: number) {
  return defineFixture({
    width,
    setup: host,
    render: () => (
      <Spoken>
        <Panel bot={base} width={width} />
      </Spoken>
    ),
    interact: async (frame) => {
      await speak(language)
      await settle(500)
      await clickWhenShown((button) => button.textContent?.trim() === 'Google')
      await settle(300)
      assertInsideCard(frame, language === 'de' ? 'Erneut verbinden' : 'Reconnect')
    }
  })
}

export const signedOutNarrowDe = accountsCard('de', RIGHT_SIDEBAR_MIN_WIDTH)
export const signedOutNarrowEn = accountsCard('en', RIGHT_SIDEBAR_MIN_WIDTH)
export const signedOutDe = accountsCard('de', 300)
export const signedOutWideEn = accountsCard('en', 420)
