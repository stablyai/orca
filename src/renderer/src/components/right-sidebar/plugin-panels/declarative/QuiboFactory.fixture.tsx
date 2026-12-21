import { useEffect, useRef, useState } from 'react'
import { RailPage } from '@/components/rail-page/RailPage'
import { RailPageHeader } from '@/components/rail-page/RailPageHeader'
import {
  FACTORY_MAIN_TAB_KEY,
  QUIBO_FACTORY_PLUGIN_KEY
} from '@/components/factory-page/quibo-factory-view'
import { useFactoryDefaultLanding } from '@/components/factory-page/use-factory-default-landing'
import { Button } from '@/components/ui/button'
import { PluginDeclarativeView } from '@/components/plugins/declarative/PluginDeclarativeView'
import { MAIL, PANELS, PANEL_CONTENT, PIPELINE, reviewTicket } from './quibo-factory.mocks'
import { defineFixture } from '@/component-fixtures/component-fixture'
import { usePluginPanelsStore } from '@/store/plugins/catalog/plugin-contribution-catalog'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import type { PluginHostListEntry } from '../../../../../../shared/plugins/plugin-list-entry'
import type { PluginDeclarativeNode } from '../../../../../../shared/plugins/declarative/plugin-declarative-catalog'
import { parsePluginDeclarativeRender } from '../../../../../../shared/plugins/declarative/plugin-declarative-messages'
import { installOrcaDeclarativeRuntime } from '../../../../../../shared/plugins/declarative/runtime/orca-module'
import type { OrcaPanelModule } from '../../../../../../shared/plugins/declarative/runtime/declarative-runtime-types'

// A glob keeps the plugin's own `orca` typings out of the renderer typecheck.
const panels = import.meta.glob<OrcaPanelModule>(
  '../../../../../../../resources/plugins/launch/quibo.quibo-factory/src/factory-{,glance-}panel.tsx'
)

// Invented tickets: column, id, workflow, title, worker, pull request number, usage.
type Row = [string, string, string, string, string, number | null, string]
const ROWS: Row[] = [
  ['queued', 'DEMO-101', 'feature', 'Add dark mode to the settings page', '', null, ''],
  ['queued', 'DEMO-102', 'bugfix', 'Fix date filter off by one day', '', null, ''],
  ['queued', 'DEMO-103', 'chore', 'Update the build image', '', null, ''],
  ['spec', 'DEMO-104', 'feature', 'Export reports as CSV', 'spec-1', null, '12k tokens'],
  ['spec', 'DEMO-105', 'feature', 'Remember the last opened project', 'spec-2', null, ''],
  ['spec', 'DEMO-106', 'research', 'Compare two queue libraries', 'spec-1', null, '30k tokens'],
  ['in-progress', 'DEMO-107', 'feature', 'Bulk archive old notes', 'builder-1', null, '84k tokens'],
  ['in-progress', 'DEMO-108', 'bugfix', 'Keep scroll position after refresh', 'builder-2', 41, ''],
  [
    'in-progress',
    'DEMO-109',
    'feature',
    'Keyboard shortcuts for the list view',
    'builder-3',
    null,
    ''
  ],
  ['review', 'DEMO-110', 'bugfix', 'Stop duplicate email reminders', 'review-1', 38, '51k tokens'],
  ['review', 'DEMO-111', 'feature', 'Show sync status in the header', 'review-2', 39, ''],
  ['review', 'DEMO-112', 'chore', 'Remove the unused legacy parser', 'review-1', 40, ''],
  ['done', 'DEMO-113', 'feature', 'Search by tag', 'builder-1', 35, '96k tokens'],
  ['done', 'DEMO-114', 'bugfix', 'Handle empty CSV uploads', 'builder-2', 36, ''],
  ['done', 'DEMO-115', 'chore', 'Rotate the log files weekly', 'builder-3', 37, '']
]

const columns = Object.fromEntries(
  ['queued', 'spec', 'in-progress', 'review', 'done'].map((column) => [
    column,
    ROWS.filter(([phase]) => phase === column).map(
      ([phase, id, workflow, title, worker, pr, usage], index) => ({
        id,
        phase,
        workflow,
        title,
        worker,
        usage,
        autoClose: phase === 'done' ? null : index !== 1,
        pr: pr ? { label: `PR #${pr}`, href: `https://example.com/pull/${pr}` } : null,
        morePrs: id === 'DEMO-113' ? 1 : 0,
        reason: '',
        needsHuman: id === 'DEMO-110',
        canary: false,
        ...PIPELINE[id]
      })
    )
  ])
)

// Claimed or pinned cards; the rest are unclaimed, or claimed by a worker on this machine.
const MACHINES = {
  here: 'MacBook',
  labels: {
    'DEMO-101': 'mini',
    'DEMO-102': 'cloud',
    'DEMO-104': 'mini',
    'DEMO-105': 'cloud',
    'DEMO-110': 'mini',
    'DEMO-113': 'cloud'
  }
}

const TICKET = {
  id: 'DEMO-104',
  title: 'Export reports as CSV',
  phase: 'spec',
  workflow: 'feature',
  worker: 'spec-1',
  spec: 'Add an **Export CSV** button to the reports page.\n\n- Columns match the table\n- Dates use ISO 8601',
  prs: [],
  reason: '',
  events: [
    { id: 1, at: 1_767_000_000_000, kind: 'claimed', cmd: '', by: 'spec-1', text: '' },
    {
      id: 2,
      at: 1_767_000_600_000,
      kind: 'comment',
      cmd: '',
      by: 'spec-1',
      text: 'Spec ready for review.'
    }
  ],
  truncated: false
}

function inputField(input: unknown, key: string): string {
  if (typeof input !== 'object' || input === null) {
    return ''
  }
  const value = Object.entries(input).find(([k]) => k === key)?.[1]
  return typeof value === 'string' ? value : ''
}

async function answer(name: string, input?: unknown): Promise<unknown> {
  if (name === 'panels') {
    return PANELS
  }
  if (name === 'panel-content') {
    const panel = inputField(input, 'name')
    return PANEL_CONTENT[panel] ?? { rows: null, data: null, error: 'Unknown panel' }
  }
  if (name === 'messages') {
    return MAIL
  }
  if (name === 'machine-labels') {
    return MACHINES
  }
  if (name === 'tickets') {
    const statusLabels = { needsHuman: 'Needs human', canary: null }
    return { columns, unmapped: [], error: null, statusLabels }
  }
  if (name === 'organisations') {
    return { names: ['Acme', 'Demo Labs'], active: 'Acme', sample: false }
  }
  if (name === 'needs-omar') {
    const items = [
      {
        key: 'a',
        reason: 'approval',
        title: 'Approve the merge for DEMO-110',
        detail: 'Review passed; waiting for you.',
        ticket: 'DEMO-110'
      },
      {
        key: 'b',
        reason: 'spec',
        title: 'Read the spec for DEMO-104',
        detail: 'Export reports as CSV.',
        ticket: 'DEMO-104'
      },
      {
        key: 'c',
        reason: 'merge',
        title: 'DEMO-111 · Show sync status in the header',
        detail: 'PR #39 is waiting for you to review and merge',
        ticket: 'DEMO-111'
      },
      {
        key: 'd',
        reason: 'goal',
        title: 'Goal off track: Ship reporting',
        detail: 'Behind the target date.',
        ticket: ''
      }
    ]
    return { items, total: items.length, warnings: [] }
  }
  if (name === 'ticket') {
    const id = inputField(input, 'id')
    return { ticket: id === 'DEMO-110' ? reviewTicket(TICKET) : TICKET, error: null, sample: true }
  }
  if (name === 'engine-actions') {
    const idle = { launch: false, approvalId: null, approvalBlocked: false, allowOnce: [] }
    const tickets = {
      'DEMO-101': { ...idle, launch: true },
      'DEMO-104': { ...idle, approvalId: 'approval-1' }
    }
    return { organisation: 'Acme', online: true, tickets, error: null }
  }
  return name === 'outage' ? { offline: [] } : 0
}

function QuiboFactory({ file = 'factory-panel' }: { file?: string }) {
  const [shown, setShown] = useState<{
    tree: PluginDeclarativeNode | null
    document: string
    revision: number
  } | null>(null)
  const handlers = useRef(new Map<string, (payload: unknown) => void>())
  useEffect(() => {
    const runtime = installOrcaDeclarativeRuntime({
      bridge: {
        plugin: { request: answer, on: () => ({ dispose: () => undefined }) },
        on: (event, handler) => {
          handlers.current.set(event, handler)
          return { dispose: () => undefined }
        }
      },
      post: (event, payload) => {
        if (event !== 'ui.render') {
          return
        }
        const rendered = parsePluginDeclarativeRender(payload)
        if (rendered.ok) {
          setShown(rendered)
          const { document, revision } = rendered
          queueMicrotask(() =>
            handlers.current.get('ui.ack')?.({ document, revision, accepted: true })
          )
        } else {
          console.error(rendered.error)
        }
      }
    })
    // Strict mode mounts twice; only the runtime that stays may run the panel's setup.
    let disposed = false
    const load = Object.entries(panels).find(([path]) => path.endsWith(`/${file}.tsx`))?.[1]
    void load?.().then(async (module) => {
      if (!disposed) {
        await runtime.boot(module)
      }
    })
    return () => {
      disposed = true
      runtime.dispose()
    }
  }, [file])
  return (
    <PluginDeclarativeView
      tree={shown?.tree ?? null}
      onEvent={(callback, args) => {
        const { document, revision } = shown ?? {}
        handlers.current.get('ui.event')?.({ document, revision, callback, args })
      }}
      onOpenLink={() => undefined}
      onLoadImage={async () => null}
    />
  )
}

async function until(ready: () => boolean): Promise<void> {
  while (!ready()) {
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

// The same frame FactoryPage draws; PluginDeclarativeView stands in for its plugin host.
function FactoryScreen() {
  return (
    <div className="flex h-[868px] flex-col">
      <RailPage as="main">
        <RailPageHeader
          title="Factory"
          close={{ label: 'Close Factory', tooltip: 'Close Factory', onClose: () => undefined }}
        />
        <div className="flex min-h-0 flex-1 flex-col">
          <QuiboFactory />
        </div>
      </RailPage>
    </div>
  )
}

function DefaultLanding() {
  useFactoryDefaultLanding()
  const view = useAppStoreKey('activeView')
  return view === 'factory' ? <FactoryScreen /> : <p className="p-4">Not landed yet</p>
}

// Sidebar width, so a tab row that does not fit shows.
export const board = defineFixture({
  width: 350,
  render: () => <QuiboFactory />,
  interact: async (frame) => {
    await until(() => Boolean(frame.textContent?.includes('DEMO-115')))
  }
})

export const pipeline = defineFixture({
  width: 1280,
  render: () => <FactoryScreen />,
  interact: (frame) => openTab(frame, 'Pipeline', 'DEMO-115')
})

export const org = defineFixture({
  width: 350,
  render: () => <QuiboFactory />,
  interact: async (frame) => {
    const tab = () =>
      [...frame.querySelectorAll<HTMLElement>('[role="tab"]')].find(
        (element) => element.textContent === 'Org'
      )
    await until(() => Boolean(tab()))
    tab()?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
    await until(() => Boolean(frame.textContent?.includes('Budgets')))
  }
})

export const main = defineFixture({
  width: 1280,
  render: () => <FactoryScreen />,
  interact: async (frame) => {
    await until(() => Boolean(frame.textContent?.includes('DEMO-115')))
  }
})

export const needsYou = defineFixture({
  width: 1280,
  render: () => <FactoryScreen />,
  interact: async (frame) => {
    const tab = () =>
      [...frame.querySelectorAll<HTMLElement>('[role="tab"]')].find((element) =>
        element.textContent?.startsWith('Needs you')
      )
    await until(() => tab()?.textContent === 'Needs you4')
    tab()?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
    await until(() => Boolean(frame.textContent?.includes('DEMO-111')))
  }
})

export const ticket = defineFixture({
  width: 1280,
  render: () => <FactoryScreen />,
  interact: async (frame) => {
    const card = () =>
      [...frame.querySelectorAll<HTMLElement>('span, p, div')].find(
        (element) => element.textContent === 'DEMO-104'
      )
    await until(() => Boolean(card()))
    card()?.click()
    await until(() => Boolean(frame.textContent?.includes('Approve spec')))
  }
})

async function openTab(frame: HTMLElement, label: string, ready: string): Promise<void> {
  const tab = () =>
    [...frame.querySelectorAll<HTMLElement>('[role="tab"]')].find((element) =>
      element.textContent?.startsWith(label)
    )
  await until(() => Boolean(tab()))
  tab()?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
  await until(() => Boolean(frame.textContent?.includes(ready)))
}

export const panelsList = defineFixture({
  width: 1280,
  render: () => <FactoryScreen />,
  interact: async (frame) => {
    await openTab(frame, 'More', 'Health')
    await openTab(frame, 'Panels', 'CI results')
    await until(() => Boolean(frame.textContent?.includes('unit tests')))
  }
})

export const mail = defineFixture({
  width: 1280,
  render: () => <FactoryScreen />,
  interact: async (frame) => {
    await openTab(frame, 'Needs you', 'Needs you')
    await until(() => Boolean(frame.textContent?.includes('last from builder-2')))
  }
})

export const pullRequest = defineFixture({
  width: 1280,
  render: () => <FactoryScreen />,
  interact: async (frame) => {
    const card = () =>
      [...frame.querySelectorAll<HTMLElement>('span, p, div')].find(
        (element) => element.textContent === 'DEMO-110'
      )
    await until(() => Boolean(card()))
    card()?.click()
    await until(() => Boolean(frame.textContent?.includes('checks failing')))
  }
})

export const glance = defineFixture({
  width: 350,
  render: () => (
    <>
      <div className="border-b border-border p-2">
        <Button size="sm" className="w-full">
          Open Factory
        </Button>
      </div>
      <QuiboFactory file="factory-glance-panel" />
    </>
  ),
  interact: async (frame) => {
    await until(() => Boolean(frame.textContent?.includes('Needs you (4)')))
  }
})

// A launch with an engine configured: the real landing hook switches to the Factory.
export const landing = defineFixture({
  width: 1280,
  store: {
    hydrationSucceeded: true,
    activeView: 'terminal',
    activeModal: 'none',
    settings: { ...getDefaultSettings('/home/demo'), pluginSystemEnabled: true }
  },
  setup: () => {
    // Landing only reads these fields.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial list entry for a mocked screen
    const plugin = {
      pluginKey: QUIBO_FACTORY_PLUGIN_KEY,
      name: 'Factory',
      status: 'running',
      panels: [{ tabKey: FACTORY_MAIN_TAB_KEY, id: 'factory-main', title: 'Factory' }]
    } as unknown as PluginHostListEntry
    window.api.plugins.list = async () => [plugin]
    window.api.plugins.getSettings = async () => ({
      settings: [],
      values: { engineUrl: 'http://engine.example.com' }
    })
    usePluginPanelsStore.getState().setPlugins([plugin])
  },
  render: () => <DefaultLanding />,
  interact: async (frame) => {
    await until(() => Boolean(frame.textContent?.includes('DEMO-115')))
  }
})
