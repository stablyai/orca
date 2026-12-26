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
const openTrees = async (frame: HTMLElement) => {
  for (const row of frame.querySelectorAll<HTMLElement>(
    '[data-worker-dock-open][aria-expanded="false"]'
  )) {
    row.click()
  }
  await new Promise((resolve) => setTimeout(resolve, 400))
}
const tree = (views: AgentChildWorkView[], width = 620) =>
  defineFixture({
    width,
    render: () => workerDockFixturePane(<Dock views={views} open />),
    interact: openTrees
  })
export const fanOut = tree([REVIEW])
export const running620 = tree([AUDIT])
export const failures = tree([FAILED_RUN, AUDIT])
export const narrow = tree([AUDIT], 340)
