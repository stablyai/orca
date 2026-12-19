// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '../../../../../../shared/repository/repo-types'

const mocks = vi.hoisted(() => ({
  toastError: vi.fn()
}))

vi.mock('sonner', () => ({
  toast: { error: mocks.toastError }
}))
vi.mock('@/i18n/use-translate', () => ({
  useTranslate: () => (_key: string, fallback: string) => fallback
}))
vi.mock('../../../ui/select', () => ({
  Select: ({
    value,
    onValueChange,
    children
  }: {
    value: string
    onValueChange: (value: string) => void
    children: React.ReactNode
  }) => (
    <select
      aria-label="External worktrees"
      value={value}
      onChange={(event) => onValueChange(event.target.value)}
    >
      {children}
    </select>
  ),
  SelectTrigger: () => null,
  SelectValue: () => null,
  SelectContent: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  SelectItem: ({ value, children }: { value: string; children: React.ReactNode }) => (
    <option value={value}>{children}</option>
  )
}))
vi.mock('../../../source-control/BaseRefPicker', () => ({
  BaseRefPicker: () => null
}))

import { RepositoryWorktreeDefaultsSection } from './RepositoryWorktreeDefaultsSection'

function makeRepo(overrides: Partial<Repo> = {}): Repo {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: section reads only these fields.
  return {
    id: 'repo-1',
    path: '/repo',
    displayName: 'demo',
    externalWorktreeVisibility: 'show',
    ...overrides
  } as Repo
}

describe('RepositoryWorktreeDefaultsSection', () => {
  afterEach(() => {
    cleanup()
  })

  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('shows an error toast and skips refreshRepo when updateRepo returns false', async () => {
    const updateRepo = vi.fn(async () => false)
    const refreshRepo = vi.fn(async () => {})

    render(
      <RepositoryWorktreeDefaultsSection
        repo={makeRepo()}
        settings={null}
        updateRepo={updateRepo}
        refreshRepo={refreshRepo}
        forceVisible
      />
    )

    fireEvent.change(screen.getByRole('combobox', { name: 'External worktrees' }), {
      target: { value: 'hide' }
    })

    await waitFor(() => {
      expect(updateRepo).toHaveBeenCalledWith('repo-1', { externalWorktreeVisibility: 'hide' })
    })
    await waitFor(() => {
      expect(mocks.toastError).toHaveBeenCalledWith('Could not save external worktree visibility.')
    })
    expect(refreshRepo).not.toHaveBeenCalled()
  })

  it('calls refreshRepo without an error toast when updateRepo returns true', async () => {
    const updateRepo = vi.fn(async () => true)
    const refreshRepo = vi.fn(async () => {})

    render(
      <RepositoryWorktreeDefaultsSection
        repo={makeRepo()}
        settings={null}
        updateRepo={updateRepo}
        refreshRepo={refreshRepo}
        forceVisible
      />
    )

    fireEvent.change(screen.getByRole('combobox', { name: 'External worktrees' }), {
      target: { value: 'hide' }
    })

    await waitFor(() => {
      expect(refreshRepo).toHaveBeenCalledWith('repo-1')
    })
    expect(mocks.toastError).not.toHaveBeenCalled()
  })
})
