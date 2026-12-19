import { useEffect, useRef, useState } from 'react'
import { PluginDeclarativeView } from '@/components/plugins/declarative/PluginDeclarativeView'
import type { PluginDeclarativeEmit } from '@/components/plugins/declarative/PluginDeclarativeControls'
import { defineFixture } from '@/component-fixtures/component-fixture'
import type { PluginDeclarativeNode } from '../../../../../../shared/plugins/declarative/plugin-declarative-catalog'
import { parsePluginDeclarativeRender } from '../../../../../../shared/plugins/declarative/plugin-declarative-messages'
import { installOrcaDeclarativeRuntime } from '../../../../../../shared/plugins/declarative/runtime/orca-module'
import type { OrcaPanelModule } from '../../../../../../shared/plugins/declarative/runtime/declarative-runtime-types'

// A glob keeps the plugin's own `orca` typings out of the renderer typecheck.
const panels = import.meta.glob<OrcaPanelModule>(
  '../../../../../../../resources/plugins/launch/quibo.quibo-factory/src/agents-panel.tsx'
)

const REPOSITORY = 'https://github.com/example/demo-shop/blob/main/'
const file = (path: string, unreviewed = false) => ({
  path,
  link: `${REPOSITORY}${path}`,
  unreviewed
})

const SERVER = {
  name: 'tickets',
  transport: 'stdio',
  command: 'demo-tickets-mcp',
  url: null,
  envKeys: ['DEMO_API_TOKEN'],
  headerKeys: []
}

const AGENTS = [
  {
    ...file('.claude/agents/implementer.md'),
    name: 'implementer',
    description: 'Implements one ticket and opens a pull request.',
    model: 'claude-sonnet-5'
  },
  {
    ...file('.claude/agents/reviewer.md', true),
    name: 'reviewer',
    description: 'Reviews a pull request against the ticket.',
    model: null
  }
]

const OVERVIEW = {
  project: 'Demo Shop',
  error: null,
  base: 'origin/main',
  agents: AGENTS,
  skills: [
    {
      ...file('.claude/skills/open-pr/SKILL.md'),
      name: 'open-pr',
      description: 'Open a pull request.'
    }
  ],
  mcpServers: [{ ...file('.mcp.json'), ...SERVER }],
  instructions: [file('AGENTS.md')],
  problems: [{ path: '.claude/agents/broken.md', message: 'Invalid front matter' }]
}

const DETAIL = {
  agent: {
    ...AGENTS[0],
    tools: ['Read', 'Edit', 'Bash'],
    skills: [
      { name: 'open-pr', file: file('.claude/skills/open-pr/SKILL.md') },
      { name: 'deploy', file: null }
    ],
    mcpServers: [{ name: 'tickets', server: SERVER }],
    prompt:
      'You implement one ticket.\n\n1. Read the ticket.\n2. Change the code.\n3. Open a pull request.',
    clipped: false
  },
  error: null
}

/** The shipped Agents view, run in the same declarative runtime the plugin frame uses. */
function AgentsPanel() {
  const [tree, setTree] = useState<PluginDeclarativeNode | null>(null)
  const events = useRef<PluginDeclarativeEmit | null>(null)
  useEffect(() => {
    const runtime = installOrcaDeclarativeRuntime({
      bridge: {
        plugin: {
          request: async (name: string) => (name === 'agents' ? OVERVIEW : DETAIL),
          on: () => ({ dispose: () => undefined })
        }
      },
      post: (event, payload) => {
        if (event !== 'ui.render') {
          return
        }
        const rendered = parsePluginDeclarativeRender(payload)
        if (rendered.ok) {
          const { document, revision } = rendered
          events.current = (callback, args) =>
            void runtime.dispatchEvent({ document, revision, callback, args })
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
      onEvent={(handler, args) => events.current?.(handler, args)}
      onOpenLink={() => undefined}
      onLoadImage={async () => null}
    />
  )
}

async function waitForText(frame: HTMLElement, text: string): Promise<void> {
  while (!frame.textContent?.includes(text)) {
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

async function openFirstAgent(frame: HTMLElement): Promise<void> {
  await waitForText(frame, 'Demo Shop')
  ;[...frame.querySelectorAll('button')].find((button) => button.textContent === 'View')?.click()
  await waitForText(frame, 'Prompt')
}

/** The width the Quibo Factory Layout preset gives the right sidebar. */
export const preset = defineFixture({
  width: 360,
  render: () => <AgentsPanel />,
  interact: (frame) => waitForText(frame, 'broken.md')
})

/** The narrowest the right sidebar can be dragged. */
export const narrow = defineFixture({
  width: 220,
  render: () => <AgentsPanel />,
  interact: (frame) => waitForText(frame, 'broken.md')
})

export const detail = defineFixture({
  width: 360,
  render: () => <AgentsPanel />,
  interact: openFirstAgent
})
