// @vitest-environment happy-dom
// Only the user's project pick that changes the selection counts as a Tasks list act (E9).
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, expect, it, vi } from 'vitest'
import type { Repo } from '../../../../shared/repository/repo-types'
import { useAppStore } from '@/store'
import { TaskPageRepositoryScope } from './RepositoryScope'

type PickerProps = { onChange: (next: Set<string>) => void; onSelectAll: () => void }
const picker = vi.hoisted(() => {
  const holder: { props: PickerProps | null } = { props: null }
  return holder
})
vi.mock('@/components/task-page/source-selection/task-project-source-combobox', () => ({
  default: (props: PickerProps) => {
    picker.props = props
    return null
  }
}))

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const repoRow = (id: string): Repo => ({
  id,
  path: `/fixture/${id}`,
  displayName: id,
  badgeColor: 'blue',
  addedAt: 0,
  kind: 'git'
})
const repos = [repoRow('repo-a'), repoRow('repo-b')]

beforeEach(() => {
  useAppStore.setState({ taskRepoPickNonce: 0 })
  const model = {
    updateSettings: async () => {},
    eligibleRepos: repos,
    repoSelection: new Set(['repo-a']),
    setRepoSelection: () => {},
    taskPickerGroups: [],
    taskPickerRepos: repos,
    getTaskPickerRepoHostLabel: () => null,
    selectedGitHubRepoExternalLink: null,
    taskSource: 'gitlab',
    taskSourceContextSummary: { title: '' }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the scope reads only the fields above.
  const scope = <TaskPageRepositoryScope model={model as never} />
  act(() => {
    createRoot(document.createElement('div')).render(scope)
  })
})

const nonce = () => useAppStore.getState().taskRepoPickNonce
const shown = (): PickerProps => {
  if (!picker.props) {
    throw new Error('the project picker did not render')
  }
  return picker.props
}

it.each([
  ['a pick that changes the selection', () => shown().onChange(new Set(['repo-b'])), 1],
  ['a pick of the selection already shown', () => shown().onChange(new Set(['repo-a'])), 0],
  ['Select all when it changes the selection', () => shown().onSelectAll(), 1]
])('records %s as a pick only when the selection changes', (_case, pick, expected) => {
  pick()
  expect(nonce()).toBe(expected)
})
