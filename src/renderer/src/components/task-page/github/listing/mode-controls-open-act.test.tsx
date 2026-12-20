// @vitest-environment happy-dom
// Switching GitHub Tasks from Project back to a list is the user opening that list (E9).
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { TaskPageGitHubViews } from './ModeControls'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let container: HTMLDivElement
let root: ReturnType<typeof createRoot>

beforeEach(() => {
  useAppStore.setState({ taskOpenAct: { nonce: 0, source: 'github' }, consumedTaskOpenActNonce: 0 })
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

function render(githubMode: 'items' | 'project'): void {
  const noop = (): void => {}
  const model = {
    githubModeButtons: [
      { id: 'issues', label: 'Issues' },
      { id: 'project', label: 'Project' }
    ],
    githubMode,
    activeGithubTaskKind: 'issues',
    projectModeVisible: true,
    setGithubMode: noop,
    setTaskResumeState: noop,
    handleSelectGithubTaskKind: noop
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the views read only the fields above.
  act(() => root.render(<TaskPageGitHubViews model={model as never} />))
}

const press = (label: string): void => {
  const button = [...container.querySelectorAll('button')].find(
    (node) => node.textContent === label
  )
  act(() => button?.click())
}

it('records a GitHub entry when the user switches from Project to a list', () => {
  render('project')
  press('Issues')
  expect(useAppStore.getState().consumeTaskOpenAct()).toBe('github')
})

it('records none when the user picks another list kind', () => {
  render('items')
  press('Issues')
  expect(useAppStore.getState().consumeTaskOpenAct()).toBeNull()
})
