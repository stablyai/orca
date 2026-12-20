import { useEffect, useState } from 'react'
import { PluginDeclarativeView } from '@/components/plugins/declarative/PluginDeclarativeView'
import { defineFixture } from '@/component-fixtures/component-fixture'
import type { PluginDeclarativeNode } from '../../../../../../shared/plugins/declarative/plugin-declarative-catalog'
import { parsePluginDeclarativeRender } from '../../../../../../shared/plugins/declarative/plugin-declarative-messages'
import { installOrcaDeclarativeRuntime } from '../../../../../../shared/plugins/declarative/runtime/orca-module'
import type { OrcaPanelModule } from '../../../../../../shared/plugins/declarative/runtime/declarative-runtime-types'

// A glob keeps the plugin's own `orca` typings out of the renderer typecheck.
const panels = import.meta.glob<OrcaPanelModule>(
  '../../../../../../../resources/plugins/launch/quibo.quibo-factory/src/budgets-panel.tsx'
)

// Invented budgets.
const DATA = {
  organisation: 'demo',
  error: null,
  budgets: [
    {
      scope: { kind: 'global', id: null },
      name: 'Whole organisation',
      tiers: [50, 80],
      limit: 100,
      spent: 64.5
    }
  ],
  targets: [{ kind: 'project', id: 'site', name: 'Project Website' }],
  doctor: { maxConcurrent: 2, maxPerWindow: 10, windowMinutes: 60 }
}

/** The shipped Budgets view, run in the same declarative runtime the plugin frame uses. */
function BudgetsPanel() {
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

async function waitForBudgets(frame: HTMLElement): Promise<void> {
  while (!frame.textContent?.includes('Save doctor cap')) {
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

/** The width the Quibo Factory Layout preset gives the right sidebar. */
export const preset = defineFixture({
  width: 360,
  render: () => <BudgetsPanel />,
  interact: waitForBudgets
})
