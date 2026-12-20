import { useEffect, useRef, useState } from 'react'
import { PluginDeclarativeView } from '@/components/plugins/declarative/PluginDeclarativeView'
import { defineFixture } from '@/component-fixtures/component-fixture'
import type { PluginDeclarativeNode } from '../../../../../../shared/plugins/declarative/plugin-declarative-catalog'
import { parsePluginDeclarativeRender } from '../../../../../../shared/plugins/declarative/plugin-declarative-messages'
import { installOrcaDeclarativeRuntime } from '../../../../../../shared/plugins/declarative/runtime/orca-module'
import type { OrcaPanelModule } from '../../../../../../shared/plugins/declarative/runtime/declarative-runtime-types'

// A glob keeps the plugin's own `orca` typings out of the renderer typecheck.
const panels = import.meta.glob<OrcaPanelModule>(
  '../../../../../../../resources/plugins/launch/quibo.quibo-factory/src/factory-panel.tsx'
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
        needsHuman: id === 'DEMO-110',
        canary: false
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

async function answer(name: string): Promise<unknown> {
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
  return name === 'outage' ? { offline: [] } : 0
}

function QuiboFactory() {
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
    void Object.values(panels)[0]?.().then(async (module) => {
      if (!disposed) {
        await runtime.boot(module)
      }
    })
    return () => {
      disposed = true
      runtime.dispose()
    }
  }, [])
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

// Sidebar width, so a tab row that does not fit shows.
export const board = defineFixture({
  width: 350,
  render: () => <QuiboFactory />,
  interact: async (frame) => {
    await until(() => Boolean(frame.textContent?.includes('DEMO-115')))
  }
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
