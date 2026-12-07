import React, { useEffect } from 'react'
import { useAppStore } from '@/store'
import { i18n, loadRendererUiLanguage } from '@/i18n/i18n'
import { defineFixture } from '../../component-fixtures/component-fixture'
import type { BotOwnTool, BotToolProblem } from '../../../../shared/bot-tools'
import { pseudoLocalizeString } from '../../../../shared/i18n/pseudo-localization'
import { RIGHT_SIDEBAR_MIN_WIDTH } from '../right-sidebar/layout/right-sidebar-width'
import { BotToolsSection } from '../settings/bots/BotToolsSection'
import { ConfirmationDialogProvider } from '../dismiss/confirmation/confirmation-dialog'
import { useTranslate } from '@/i18n/use-translate'
import { BotToolLogo } from './apps/BotToolAppRow'
import { BotConnectorPageRow } from './BotConnectorPageRow'
import { openBotConnectorPage } from './bot-connector-page'
import { ConnectorStatus } from './bot-connector-row-parts'
import { base, Panel, settle, stub } from './bot-connectors-host-fixture'

// A tool whose saved sign-in or key is gone while its server can't say which it needs: the host
// names the reason and each window words it. German UI, with a pseudo-expanded stand-in for a long
// translation of the new line until the catalogs have one.
const tool: BotOwnTool = {
  name: 'acme-notes',
  detail: 'https://mcp.acme-notes.example/mcp',
  remote: false
}
const lost: BotToolProblem = {
  kind: 'failed',
  reason: 'lost-login',
  detail: 'Orca can’t find this tool’s saved sign-in or key on this computer.'
}
const hostText: BotToolProblem = {
  kind: 'failed',
  detail: 'Error: connect ECONNREFUSED 127.0.0.1:4000\n    at TCPConnectWrap.afterConnect'
}
/** A local tool whose command line runs to about 120 characters. */
const stdioTool: BotOwnTool = {
  name: 'acme-notes',
  detail:
    'npx -y @acme-notes/mcp-server@2.4.1 --workspace acme-product-team --region eu-west-1 --read-only --log-level warn --no-color',
  remote: false
}
const LONG_LINE = pseudoLocalizeString('Saved sign-in or key is missing', { expand: true })

let holdProblems = false

function host(problem: BotToolProblem, owned: BotOwnTool = tool): () => void {
  return () => {
    holdProblems = false
    // The page stays warm between fixtures; each starts on the list.
    openBotConnectorPage(null)
    stub({
      linearLinked: false,
      composio: false,
      owned: [owned],
      problems: () =>
        holdProblems ? new Promise(() => {}) : Promise.resolve({ [tool.name]: problem })
    })
  }
}

const LINE_KEY = 'bots.tools.lostLogin'
let undoSpeak: (() => void) | null = null

/** Switches the UI language, and the new line's stand-in for German, until the fixture unmounts. */
async function speak(language: 'de' | 'en'): Promise<void> {
  undoSpeak?.()
  const uiLanguage = useAppStore.getState().settings?.uiLanguage
  const previous = i18n.language
  useAppStore.setState((state) => ({
    settings: state.settings && { ...state.settings, uiLanguage: language }
  }))
  await i18n.changeLanguage(await loadRendererUiLanguage(language))
  const lng = i18n.language
  const configured = i18n.options.ns
  const namespaces =
    typeof configured === 'string' ? [configured] : [...(configured ?? ['translation'])]
  const before = namespaces.map((ns) => [ns, i18n.getResource(lng, ns, LINE_KEY)] as const)
  if (language !== 'en') {
    for (const ns of namespaces) {
      i18n.addResource(lng, ns, LINE_KEY, LONG_LINE)
    }
  }
  undoSpeak = () => {
    undoSpeak = null
    for (const [ns, value] of before) {
      if (typeof value === 'string') {
        i18n.addResource(lng, ns, LINE_KEY, value)
      } else {
        const tools: unknown = i18n.getResource(lng, ns, 'bots.tools')
        if (tools && typeof tools === 'object') {
          Reflect.deleteProperty(tools, 'lostLogin')
        }
      }
    }
    useAppStore.setState((state) => ({
      settings:
        state.settings &&
        (uiLanguage === undefined ? state.settings : { ...state.settings, uiLanguage })
    }))
    void i18n.changeLanguage(previous)
  }
}

/** Puts the language and the global 'de' bundle back when the explorer moves on. */
function Spoken({ children }: { children: React.ReactNode }): React.JSX.Element {
  useEffect(() => () => undoSpeak?.(), [])
  return <>{children}</>
}

async function shown(frame: HTMLElement, text: string): Promise<HTMLElement> {
  for (let tries = 0; tries < 80; tries++) {
    const match = [...frame.querySelectorAll<HTMLElement>('p, span')].find(
      (element) => element.textContent?.trim() === text
    )
    if (match) {
      return match
    }
    await settle(50)
  }
  throw new Error(`Never showed: ${text}`)
}

async function openRow(frame: HTMLElement): Promise<void> {
  for (let tries = 0; tries < 80; tries++) {
    const row = [...frame.querySelectorAll<HTMLButtonElement>('button')].find((button) =>
      button.textContent?.includes('Acme')
    )
    if (row) {
      row.click()
      await settle(200)
      return
    }
    await settle(50)
  }
  throw new Error('No Acme row')
}

/** The page header's fix (Check again), before its ⋯ menu. */
function headerFix(frame: HTMLElement): HTMLButtonElement {
  const fix = frame.querySelector<HTMLButtonElement>('span.relative.shrink-0 > button')
  if (!fix) {
    throw new Error('No Check again')
  }
  return fix
}

/** Fails when a narrow row's actions squeeze the text beside them to a few letters. */
function readable(element: Element | null, minWidth: number, what: string): void {
  if (!element) {
    throw new Error(`No ${what}`)
  }
  const width = element.getBoundingClientRect().width
  if (width < minWidth) {
    throw new Error(`The ${what} is squeezed to ${Math.round(width)}px`)
  }
}

function connectors(
  language: 'de' | 'en',
  step: 'list' | 'page' | 'checking',
  width: number = RIGHT_SIDEBAR_MIN_WIDTH
) {
  return defineFixture({
    width,
    setup: host(lost),
    render: () => (
      <Spoken>
        <Panel bot={base} width={width} />
      </Spoken>
    ),
    interact: async (frame) => {
      await speak(language)
      if (step === 'list') {
        await settle(400)
        return
      }
      await openRow(frame)
      const line = language === 'en' ? 'Saved sign-in or key is missing' : LONG_LINE
      const header = await shown(frame, line)
      if (header.scrollWidth > header.clientWidth + 1) {
        throw new Error('The open page must show the whole line')
      }
      if (frame.querySelector('p.font-mono')) {
        throw new Error('A reason line must not repeat as a mono body')
      }
      readable(frame.querySelector('h2'), 120, 'page title')
      if (step === 'checking') {
        holdProblems = true
        headerFix(frame).click()
        await settle(400)
      }
    }
  })
}

export const connectorsListDe = connectors('de', 'list')
export const connectorsPageDe = connectors('de', 'page')
export const connectorsCheckingDe = connectors('de', 'checking')
export const connectorsPageEn = connectors('en', 'page')
export const connectorsPageEnWide = connectors('en', 'page', 400)

/** Host text keeps its mono body, so the reason path didn't swallow it. */
export const connectorsPageHostText = defineFixture({
  width: RIGHT_SIDEBAR_MIN_WIDTH,
  setup: host(hostText),
  render: () => (
    <Spoken>
      <Panel bot={base} width={RIGHT_SIDEBAR_MIN_WIDTH} />
    </Spoken>
  ),
  interact: async (frame) => {
    await speak('en')
    await openRow(frame)
    await settle(300)
  }
})

function toolsRow(
  language: 'de' | 'en',
  problem: BotToolProblem,
  width = 360,
  owned: BotOwnTool = tool
) {
  return defineFixture({
    width,
    setup: host(problem, owned),
    render: () => (
      <Spoken>
        <ConfirmationDialogProvider>
          <div className="bg-background p-2">
            <BotToolsSection bot={base} />
          </div>
        </ConfirmationDialogProvider>
      </Spoken>
    ),
    interact: async (frame) => {
      await speak(language)
      await openRow(frame)
      await settle(300)
      const address = [...frame.querySelectorAll('p.font-mono')].find(
        (element) => element.textContent === owned.detail
      )
      readable(address ?? null, 160, 'tool address')
      if (address && address.scrollWidth > address.clientWidth + 1) {
        throw new Error('The tool address must show in full, not cut off')
      }
    }
  })
}

export const settingsToolsRowDe = toolsRow('de', lost)
export const settingsToolsRowHostText = toolsRow('en', hostText)
export const settingsToolsRowHostTextWide = toolsRow('en', hostText, 720)
export const settingsToolsRowCommand = toolsRow('en', hostText, 360, stdioTool)
/** Just wide enough for the address's basis beside its actions, so a long command wraps beside them. */
export const settingsToolsRowCommandBeside = toolsRow('en', hostText, 480, stdioTool)

/** A page header with a status line, a fix and ⋯ at the narrowest panel, as a connector draws it. */
function KeyMissingPage(): React.JSX.Element {
  const t = useTranslate()
  return (
    <div
      data-key-panel
      style={{ width: RIGHT_SIDEBAR_MIN_WIDTH }}
      className="@container/connectors-panel bg-sidebar px-2 py-3 text-sidebar-foreground"
    >
      <BotConnectorPageRow
        rowKey="acme-notes"
        page="acme-notes"
        icon={null}
        logo={<BotToolLogo name={tool.name} detail={tool.detail} />}
        name="Acme notes"
        description="mcp.acme-notes.example"
        status={null}
        notice={
          <ConnectorStatus
            label={t('bots.toolApp.keyMissing', 'Saved key is missing')}
            tone="attention"
            checking={false}
          />
        }
        fix={{ label: t('bots.toolApp.enterKey', 'Enter key'), onClick: () => {} }}
        actions={{ remove: { label: 'Remove Acme notes', onSelect: () => {} } }}
      >
        {null}
      </BotConnectorPageRow>
    </div>
  )
}

function keyMissingPage(language: 'de' | 'en') {
  return defineFixture({
    width: RIGHT_SIDEBAR_MIN_WIDTH,
    setup: () => openBotConnectorPage(null),
    render: () => (
      <Spoken>
        <KeyMissingPage />
      </Spoken>
    ),
    interact: async (frame) => {
      await speak(language)
      await settle(300)
      const panel = frame.querySelector<HTMLElement>('[data-key-panel]')
      if (!panel) {
        throw new Error('No panel')
      }
      // Inside the panel's own px-2 padding.
      const edge = panel.getBoundingClientRect().right - 8
      for (const element of panel.querySelectorAll('h2, button, span')) {
        if (element.getBoundingClientRect().right > edge + 1) {
          throw new Error(`“${element.textContent}” runs past the panel`)
        }
      }
      readable(panel.querySelector('h2'), 120, 'page title')
    }
  })
}

export const keyMissingPageEn = keyMissingPage('en')
export const keyMissingPageDe = keyMissingPage('de')
