import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { TaskPageGitHubSavedFilters } from './SavedFilters'

const appliedTaskSearch = 'is:pr is:open author:@me status:failure'
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the menu reads only these fields; the apply handler is never fired by this static fixture.
const groups = {
  githubSearch: { appliedTaskSearch, taskSearchInput: appliedTaskSearch },
  githubMutations: { activeGithubTaskKind: 'prs' },
  githubSearchActions: { applyGithubTaskQuery: () => {} }
} as unknown as Parameters<typeof TaskPageGitHubSavedFilters>[0]['groups']

const store = {
  settings: {
    ...getDefaultSettings('/home/user'),
    githubSavedFilters: [
      {
        id: 'backend',
        name: 'Blocked on backend',
        query: 'is:pr is:open review-requested:@backend'
      },
      { id: 'failing-ci', name: 'My PRs failing CI', query: appliedTaskSearch },
      { id: 'milestone', name: 'Milestone 3 issues', query: 'is:issue is:open milestone:"M3"' }
    ]
  }
}

function openMenu(frame: HTMLElement): void {
  frame.querySelector<HTMLButtonElement>('button[aria-label="Saved filters"]')?.click()
}

export const menu = defineFixture({
  width: 420,
  store,
  render: () => (
    <div className="min-h-80 p-4">
      <TaskPageGitHubSavedFilters groups={groups} />
    </div>
  ),
  interact: openMenu
})

export const saveDialog = defineFixture({
  width: 560,
  store,
  render: () => (
    <div className="min-h-96 p-4">
      <TaskPageGitHubSavedFilters groups={groups} />
    </div>
  ),
  interact: async (frame) => {
    openMenu(frame)
    await new Promise((resolve) => requestAnimationFrame(resolve))
    const save = [...document.querySelectorAll<HTMLButtonElement>('button')].find(
      (button) => button.textContent === 'Save current filter'
    )
    save?.click()
  }
})
