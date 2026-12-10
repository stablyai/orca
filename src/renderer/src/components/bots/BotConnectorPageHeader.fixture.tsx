// Connector pages at the sidebar's narrowest, in English and German, with every connector needing
// the owner: each page header's status, fix and ⋯ must stay inside the panel.
import React, { useEffect } from 'react'
import { useAppStore } from '@/store'
import { i18n, loadRendererUiLanguage } from '@/i18n/i18n'
import { defineFixture } from '../../component-fixtures/component-fixture'
import type { BotOwnTool } from '../../../../shared/bot-tools'
import { RIGHT_SIDEBAR_MIN_WIDTH } from '../right-sidebar/layout/right-sidebar-width'
import { openBotConnectorPage } from './bot-connector-page'
import { webhookSummaryFixture } from './webhooks/webhook-summary.test-fixture'
import {
  base,
  insidePanel,
  Panel,
  settle,
  stub,
  type StubOptions
} from './bot-connectors-host-fixture'

const LONG_EMAIL = 'carol.lee.operations-team@globex-international.example'

const keyMissing: BotOwnTool = {
  name: 'globex-keys',
  detail: 'https://mcp.globex-keys.example/mcp',
  remote: false,
  keyMissing: true
}
const wontStart: BotOwnTool = {
  name: 'acme-notes',
  detail: 'https://mcp.acme-notes.example/mcp',
  remote: false
}

/** Every connector needs the owner: Google's long reconnect, gh, Composio's key, two tools, a hook. */
const everyFix: StubOptions = {
  linearLinked: true,
  composio: true,
  keys: ['rejected'],
  ghSignedOut: true,
  googleReconnect: LONG_EMAIL,
  owned: [keyMissing, wontStart],
  problems: () =>
    Promise.resolve({ [wontStart.name]: { kind: 'failed', detail: 'Error: spawn ENOENT' } }),
  webhooks: { hooks: [webhookSummaryFixture({ botId: base.id, lastCall: null })], calls: [] }
}

/** Switches the UI language for the fixture, putting English back when it unmounts. */
async function speak(language: 'de' | 'en'): Promise<void> {
  useAppStore.setState((state) => ({
    settings: state.settings && { ...state.settings, uiLanguage: language }
  }))
  await i18n.changeLanguage(await loadRendererUiLanguage(language))
}

function Spoken({ children }: { children: React.ReactNode }): React.JSX.Element {
  useEffect(() => () => void speak('en'), [])
  return <>{children}</>
}

function narrowPanel(language: 'de' | 'en', check: (frame: HTMLElement) => Promise<void>) {
  return defineFixture({
    width: RIGHT_SIDEBAR_MIN_WIDTH,
    setup: () => {
      // The page stays warm between fixtures; each starts on the list.
      openBotConnectorPage(null)
      stub(everyFix)
    },
    render: () => (
      <Spoken>
        <Panel bot={base} width={RIGHT_SIDEBAR_MIN_WIDTH} />
      </Spoken>
    ),
    interact: async (frame) => {
      await speak(language)
      await settle(600)
      await check(frame)
    }
  })
}

function panelOf(frame: HTMLElement): HTMLElement {
  const panel = frame.querySelector<HTMLElement>('.bg-sidebar')
  if (!panel) {
    throw new Error('No panel')
  }
  return panel
}

/** The list's row buttons, stretched over each row; hidden while a page shows. */
function rows(panel: HTMLElement): HTMLButtonElement[] {
  return [...panel.querySelectorAll<HTMLButtonElement>('button[class*="after:absolute"]')].filter(
    (button) => button.offsetParent !== null
  )
}

/** The shown page's header: its logo, title, and the line of status, fix and ⋯. */
function shownHeader(panel: HTMLElement): HTMLElement | null {
  const title = [...panel.querySelectorAll<HTMLElement>('h2')].find(
    (heading) => heading.offsetParent !== null
  )
  return title?.closest<HTMLElement>('div.gap-3') ?? null
}

/** Google's page: its fix names the account to reconnect, a long address. */
async function googleReconnect(frame: HTMLElement): Promise<void> {
  const panel = panelOf(frame)
  const row = rows(panel).find((button) => button.textContent?.trim() === 'Google')
  if (!row) {
    throw new Error('No Google row')
  }
  row.click()
  await settle(400)
  const header = shownHeader(panel)
  const fix = [...(header?.querySelectorAll('button') ?? [])].find((button) =>
    button.textContent?.includes(LONG_EMAIL)
  )
  if (!header || !fix) {
    throw new Error('No reconnect fix in the Google header')
  }
  insidePanel(panel, header)
  if (fix.scrollWidth > fix.clientWidth + 1) {
    throw new Error('The reconnect label must show in full')
  }
}

/** Opens each connector's page in turn and checks its header fits. */
async function everyPage(frame: HTMLElement): Promise<void> {
  const panel = panelOf(frame)
  const count = rows(panel).length
  if (count < 8) {
    throw new Error(`Only ${count} connector rows`)
  }
  for (let index = 0; index < count; index++) {
    const row = rows(panel)[index]
    const name = row?.textContent ?? ''
    row?.click()
    await settle(300)
    const header = shownHeader(panel)
    if (!header) {
      throw new Error(`No page for ${name}`)
    }
    try {
      insidePanel(panel, header)
    } catch (error) {
      throw new Error(`${name}: ${error instanceof Error ? error.message : String(error)}`)
    }
    openBotConnectorPage(null)
    await settle(200)
  }
}

export const googleReconnectEn = narrowPanel('en', googleReconnect)
export const googleReconnectDe = narrowPanel('de', googleReconnect)
export const everyPageEn = narrowPanel('en', everyPage)
export const everyPageDe = narrowPanel('de', everyPage)
