import { useEffect, useState } from 'react'
import { PluginDeclarativeView } from '@/components/plugins/declarative/PluginDeclarativeView'
import { defineFixture } from '@/component-fixtures/component-fixture'
import type { PluginDeclarativeNode } from '../../../../../../shared/plugins/declarative/plugin-declarative-catalog'
import { parsePluginDeclarativeRender } from '../../../../../../shared/plugins/declarative/plugin-declarative-messages'
import { installOrcaDeclarativeRuntime } from '../../../../../../shared/plugins/declarative/runtime/orca-module'
import type { OrcaPanelModule } from '../../../../../../shared/plugins/declarative/runtime/declarative-runtime-types'

// A glob keeps the plugin's own `orca` typings out of the renderer typecheck.
const panels = import.meta.glob<OrcaPanelModule>(
  '../../../../../../../resources/plugins/launch/quibo.quibo-factory/src/inbox-panel.tsx'
)

// Invented queue.
const QUEUE = {
  total: 2,
  warnings: [],
  items: [
    {
      key: 'agent:pane',
      reason: 'blocked',
      title: 'docs-writer',
      detail: 'Agent is blocked and waiting for input',
      ticket: ''
    },
    {
      key: 'goal:launch',
      reason: 'goal',
      title: 'Open the beta',
      detail: 'Sign-ups: 120 of 500 · $64.50 of $100.00 spent · due 2027-01-31',
      ticket: ''
    }
  ]
}

const REPLIES: Record<string, unknown> = {
  'needs-omar': QUEUE,
  messages: { messages: [], error: null, sample: true }
}

/** The shipped Inbox view, run in the same declarative runtime the plugin frame uses. */
function InboxPanel() {
  const [tree, setTree] = useState<PluginDeclarativeNode | null>(null)
  useEffect(() => {
    const runtime = installOrcaDeclarativeRuntime({
      bridge: {
        plugin: {
          request: async (method: string) => REPLIES[method] ?? null,
          on: () => ({ dispose: () => undefined })
        }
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

async function waitForQueue(frame: HTMLElement): Promise<void> {
  while (!frame.textContent?.includes('Open the beta')) {
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

/** The width the Quibo Factory Layout preset gives the right sidebar. */
export const preset = defineFixture({
  width: 360,
  render: () => <InboxPanel />,
  interact: waitForQueue
})
