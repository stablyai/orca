// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { projectHostSetupProjectionFromRepos } from '../../../../../../shared/project/host-setup/project-host-setup-projection'
import { useAppStore } from '@/store'
import { RepositoryCheckoutsSection } from './RepositoryHostSetupsSection'

const upstream = { owner: 'example', repo: 'orca' }
const localA: Repo = {
  id: 'orca-a',
  path: '/code/orca-a',
  displayName: 'orca',
  badgeColor: '',
  addedAt: 0,
  upstream
}
const localB: Repo = { ...localA, id: 'orca-b', path: '/code/orca-b' }
const sshCheckout: Repo = { ...localA, id: 'orca-ssh', path: '/srv/orca', connectionId: 'devbox' }

afterEach(() => {
  cleanup()
  useAppStore.setState({
    repos: [],
    projects: [],
    projectHostSetups: [],
    sshTargetLabels: new Map()
  })
})

describe('RepositoryCheckoutsSection', () => {
  it('matches ssh search for SSH checkouts, preserves host group node on sibling removal, and drops pending remove dialog when hidden', () => {
    const repos = [localA, localB, sshCheckout]
    useAppStore.setState({
      repos,
      projects: [],
      projectHostSetups: [],
      sshTargetLabels: new Map([['devbox', 'Staging Box']])
    })
    const { setups } = projectHostSetupProjectionFromRepos(repos)
    const [setupA, setupB, setupSsh] = setups

    const baseProps = {
      repo: localA,
      selectedSetup: setupA,
      selectionKey: 'github:example/orca',
      removeCheckout: async () => {},
      searchQuery: 'ssh'
    }

    const view = render(<RepositoryCheckoutsSection {...baseProps} setups={[setupA, setupSsh]} />)
    expect(screen.getByText('/srv/orca')).toBeTruthy()

    view.rerender(
      <RepositoryCheckoutsSection
        {...baseProps}
        setups={[setupA, setupSsh]}
        searchQuery="staging box"
      />
    )
    expect(screen.getByText('/srv/orca')).toBeTruthy()

    // Local-only project does not match an ssh query.
    view.rerender(<RepositoryCheckoutsSection {...baseProps} setups={[setupA, setupB]} />)
    expect(screen.queryByText('/code/orca-a')).toBeNull()

    // Show both local siblings in one host group, open Remove on A, and verify B's group node stays mounted if A leaves.
    view.rerender(
      <RepositoryCheckoutsSection {...baseProps} setups={[setupA, setupB]} searchQuery="" />
    )
    const groupBefore = screen.getByRole('group')
    const buttonB = screen.getByRole('button', { name: /^orca-b\b/ })
    buttonB.focus()
    expect(document.activeElement).toBe(buttonB)

    view.rerender(
      <RepositoryCheckoutsSection
        {...baseProps}
        selectedSetup={setupB}
        setups={[setupB]}
        searchQuery=""
      />
    )
    expect(screen.getByRole('group')).toBe(groupBefore)
    expect(document.activeElement).toBe(buttonB)

    // Open Remove dialog for A, hide it when sibling B disappears, then return B: dialog must stay closed.
    view.rerender(
      <RepositoryCheckoutsSection {...baseProps} setups={[setupA, setupB]} searchQuery="" />
    )
    fireEvent.click(screen.getByRole('button', { name: 'Remove checkout /code/orca-a' }))
    expect(screen.getByRole('dialog')).toBeTruthy()

    view.rerender(<RepositoryCheckoutsSection {...baseProps} setups={[setupA]} searchQuery="" />)
    expect(screen.queryByRole('dialog')).toBeNull()

    view.rerender(
      <RepositoryCheckoutsSection {...baseProps} setups={[setupA, setupB]} searchQuery="" />
    )
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
