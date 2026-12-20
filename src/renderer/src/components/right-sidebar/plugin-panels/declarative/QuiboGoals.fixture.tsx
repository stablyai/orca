import { useEffect, useState } from 'react'
import { PluginDeclarativeView } from '@/components/plugins/declarative/PluginDeclarativeView'
import { defineFixture } from '@/component-fixtures/component-fixture'
import type { PluginDeclarativeNode } from '../../../../../../shared/plugins/declarative/plugin-declarative-catalog'
import { parsePluginDeclarativeRender } from '../../../../../../shared/plugins/declarative/plugin-declarative-messages'
import { installOrcaDeclarativeRuntime } from '../../../../../../shared/plugins/declarative/runtime/orca-module'
import type { OrcaPanelModule } from '../../../../../../shared/plugins/declarative/runtime/declarative-runtime-types'

// A glob keeps the plugin's own `orca` typings out of the renderer typecheck.
const panels = import.meta.glob<OrcaPanelModule>(
  '../../../../../../../resources/plugins/launch/quibo.quibo-factory/src/goals-panel.tsx'
)

// Invented goals.
const DATA = {
  configured: true,
  sample: true,
  error: null,
  goals: [
    {
      id: 'launch',
      title: 'Open the beta',
      metric: 'Sign-ups',
      current: 120,
      target: 500,
      spent: 64.5,
      budget: 100,
      deadline: '2027-01-31T00:00:00.000Z',
      done: 5,
      total: 9,
      offTrack: true,
      closed: false,
      milestones: [
        { id: 'page', title: 'Landing page', done: 4, total: 4 },
        { id: 'invites', title: 'Invite flow', done: 1, total: 5 }
      ]
    },
    {
      id: 'docs',
      title: 'Document the API',
      metric: 'Endpoints documented',
      current: 30,
      target: 40,
      spent: 8,
      budget: 50,
      deadline: '2027-02-15T00:00:00.000Z',
      done: 3,
      total: 4,
      offTrack: false,
      closed: false,
      milestones: [{ id: 'reference', title: 'Reference pages', done: 3, total: 4 }]
    },
    {
      id: 'import',
      title: 'Import old notes',
      metric: 'Notes imported',
      current: 80,
      target: 80,
      spent: 12,
      budget: 20,
      deadline: '2026-11-30T00:00:00.000Z',
      done: 2,
      total: 2,
      offTrack: false,
      closed: true,
      milestones: []
    }
  ]
}

/** The shipped Goals view, run in the same declarative runtime the plugin frame uses. */
function GoalsPanel() {
  const [tree, setTree] = useState<PluginDeclarativeNode | null>(null)
  useEffect(() => {
    const runtime = installOrcaDeclarativeRuntime({
      bridge: {
        plugin: { request: async () => DATA, on: () => ({ dispose: () => undefined }) }
      },
      post: (event, payload) => {
        if (event !== 'ui.render') {
          return
        }
        const rendered = parsePluginDeclarativeRender(payload)
        if (rendered.ok) {
          setTree(rendered.tree)
        } else {
          console.error(rendered.error)
        }
      }
    })
    void Object.values(panels)[0]?.().then((module) => runtime.boot(module))
    return () => runtime.dispose()
  }, [])
  return (
    <PluginDeclarativeView
      tree={tree}
      onEvent={() => undefined}
      onOpenLink={() => undefined}
      onLoadImage={async () => null}
    />
  )
}

async function waitForGoals(frame: HTMLElement): Promise<void> {
  while (!frame.textContent?.includes('Document the API')) {
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

/** The width the Quibo Factory Layout preset gives the right sidebar. */
export const preset = defineFixture({
  width: 360,
  render: () => <GoalsPanel />,
  interact: waitForGoals
})
