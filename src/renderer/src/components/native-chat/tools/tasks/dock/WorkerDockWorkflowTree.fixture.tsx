import { defineFixture } from '../../../../../component-fixtures/component-fixture'
import type { AgentChildWorkView } from '../../../../../../../shared/agent-status/child-work/agent-status-child-work-view'
import { workerDockFixturePane } from './worker-dock-pane-fixture'
import {
  AUDIT,
  Dock,
  FAILED_RUN,
  ago,
  child,
  running,
  workflow
} from './worker-dock-agents-fixture'

// A fan-out as it starts: every reviewer in its first shell call, two phases still to come.
const FAN_OUT = [
  'workspace-list',
  'terminal-users',
  'chat-users',
  'creation-flows',
  'nav-settings',
  'empty-states',
  'keyboard',
  'drag-reorder',
  'search',
  'badges',
  'density',
  'narrow-panes',
  'theming',
  'copy'
]
const REVIEW = child(
  'wf-review',
  'workflow',
  'Review the example sidebar mock for regressions and new-user clarity',
  ago(15),
  {
    workflow: workflow([
      [
        'Review',
        FAN_OUT.map((name, at) =>
          running(
            `r${at}`,
            `review:reg-${name}`,
            at % 3 === 2 ? 'Read' : 'Bash',
            at % 3 === 2
              ? '/Users/example/projects/sample-app/src/sidebar/list.tsx'
              : at % 3
                ? 'F="/Users/example/projects/sample-app/mock.html"; grep -n "thread" "$F" | head -40'
                : 'cd /Users/example/projects/sample-app && rg -n "sidebar" src',
            4_000,
            15
          )
        )
      ],
      ['Verify', []],
      ['Critic', []]
    ])
  }
)
const openTrees = async (frame: HTMLElement, selector: string) => {
  for (const row of frame.querySelectorAll<HTMLElement>(selector)) {
    row.click()
  }
  await new Promise((resolve) => setTimeout(resolve, 400))
}
const tree = (
  views: AgentChildWorkView[],
  width = 620,
  selector = '[data-worker-dock-open][aria-expanded="false"]'
) =>
  defineFixture({
    width,
    render: () => workerDockFixturePane(<Dock views={views} open />),
    interact: (frame) => openTrees(frame, selector)
  })
export const fanOut = tree([REVIEW])
export const running620 = tree([AUDIT])
export const failures = tree([FAILED_RUN, AUDIT])
export const narrow = tree([AUDIT], 340)

const complete = child('wf-samples', 'workflow', 'Prepare samples', ago(600), {
  membership: 'settled',
  state: 'done',
  outcome: 'succeeded',
  settledAt: ago(420),
  stoppable: false,
  workflow: workflow([['Prepare', FAN_OUT.map((label) => ({ label, state: 'done' }))]])
})
const stopped = child('wf-export', 'workflow', 'Review the sample export', ago(180), {
  membership: 'settled',
  state: 'done',
  outcome: 'cancelled',
  settledAt: ago(120),
  stoppable: false,
  workflow: workflow([
    ['Audit', ['Layout', 'Links', 'Images'].map((label) => ({ label, state: 'running' }))],
    ['Verify', []]
  ])
})
const subagent = child('summary', 'agent', 'Summarize samples', ago(360), {
  membership: 'settled',
  state: 'done',
  outcome: 'succeeded',
  settledAt: ago(240),
  stoppable: false
})

const openStopped = '[data-worker-dock-open*="wf-export"][aria-expanded="false"]'
export const stoppedAfterSuccess = tree([complete, stopped], 560, openStopped)
export const stoppedWithSubagent = tree([complete, subagent, stopped], 340, openStopped)
export const newerSubagent = tree([complete, stopped, { ...subagent, settledAt: ago(60) }])
