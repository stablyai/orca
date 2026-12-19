// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { RepositoryFormatterSection } from './RepositoryFormatterSection'

vi.mock('../section-layout/SearchableSetting', () => ({
  SearchableSetting: ({ children }: { children: ReactNode }) => <div>{children}</div>
}))

vi.mock('../section-layout/SettingsGroup', () => ({
  SettingsGroup: ({ children }: { children: ReactNode }) => <div>{children}</div>
}))

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

const repo: Repo = {
  id: 'repo-1',
  path: '/repo',
  displayName: 'repo',
  badgeColor: '#fff',
  addedAt: 1,
  kind: 'git'
}

afterEach(cleanup)

describe('RepositoryFormatterSection re-entry guard', () => {
  it('calls updateRepo only once on synchronous double submit', async () => {
    const pending = deferred<boolean>()
    const updateRepo = vi.fn(() => pending.promise)

    render(<RepositoryFormatterSection repo={repo} updateRepo={updateRepo} />)

    const commandInput = screen.getByLabelText('Command')
    fireEvent.change(commandInput, { target: { value: 'prettier --stdin-filepath "${file}"' } })
    const form = commandInput.closest('form')!

    act(() => {
      fireEvent.submit(form)
      fireEvent.submit(form)
    })

    expect(updateRepo).toHaveBeenCalledTimes(1)

    await act(async () => {
      pending.resolve(true)
      await pending.promise
    })
  })
})
