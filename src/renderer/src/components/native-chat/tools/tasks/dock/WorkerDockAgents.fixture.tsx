import { useState } from 'react'
import { defineFixture } from '../../../../../component-fixtures/component-fixture'
import { NativeChatBackgroundTasksStatus } from '../NativeChatBackgroundTasksStatus'
import type { AgentChildWorkView } from '../../../../../../../shared/agent-status/child-work/agent-status-child-work-view'
import { workerDockFixturePane } from './worker-dock-pane-fixture'

// Made-up agents, one per provider shape, all through the views every provider's host publishes.
const T0 = Date.now()
const ago = (seconds: number) => T0 - seconds * 1000

function child(
  id: string,
  kind: AgentChildWorkView['kind'],
  description: string,
  startedAt: number,
  extra: Partial<AgentChildWorkView> = {}
): AgentChildWorkView {
  return {
    id,
    providerId: id,
    kind,
    description,
    state: 'working',
    membership: 'live',
    firstObservedAt: startedAt,
    observedAt: T0,
    stoppable: true,
    invocation: { invocationId: `${id}-run`, generation: 1 },
    ...extra
  }
}

const SONNET = 'claude-sonnet-5-6'
const operation = (toolName: string, input: string): AgentChildWorkView['operation'] => ({
  toolName,
  input,
  basis: 'open',
  observedAt: T0
})
const CODEX = [
  child('codex-1', 'agent', 'Trace the resize path', ago(132), {
    model: 'gpt-5.5',
    effort: 'high',
    totalTokens: 88_300,
    operation: operation('shell', 'rg -n onResize src/example')
  }),
  child('codex-2', 'agent', 'Review the example tests', ago(65), {
    model: 'gpt-5.5',
    effort: 'medium',
    totalTokens: 19_200,
    lastMessage: 'Two of the sample tests never await their setup.'
  })
]
const ANTIGRAVITY = [
  child('agy-1', 'agent', 'Map the settings screens', ago(47), {
    totalTokens: 31_500,
    operation: operation('Read', 'src/example/settings.tsx')
  }),
  child('agy-2', 'agent', 'Check keyboard focus order', ago(44), {
    operation: operation('Bash', 'npm run example:focus')
  })
]

const noop = () => {}
const MANY = Array.from({ length: 8 }, (_, at) =>
  child(`many-${at}`, 'agent', `Audit example module ${at + 1}`, ago(30 + at * 17), {
    model: SONNET,
    totalTokens: 9_000 + at * 6_100,
    operation: operation(at % 2 ? 'Read' : 'Bash', at % 2 ? `src/example/${at}.ts` : 'npm test')
  })
)

function Dock({ views }: { views: AgentChildWorkView[] }) {
  const [expanded, setExpanded] = useState(true)
  return (
    <NativeChatBackgroundTasksStatus
      sessionId="fixture-session"
      tasks={[]}
      settledTasks={[]}
      childViews={views}
      supportsTaskStop
      offersStopAll={false}
      stoppingTaskIds={new Set()}
      stoppingAll={false}
      indicatorActive
      isVisible
      expanded={expanded}
      onExpandedChange={setExpanded}
      onStop={noop}
      onShowAgent={noop}
    />
  )
}

const chat = (views: AgentChildWorkView[]) =>
  defineFixture({
    width: 620,
    render: () => workerDockFixturePane(<Dock views={views} />)
  })

export const codexAgents = chat(CODEX)
export const antigravityAgents = chat(ANTIGRAVITY)
export const manyAgents = chat(MANY)
