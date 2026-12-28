// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { Repo } from '#shared/repository/repo-types'
import { getRepoSetupAgentStartupPolicy } from '#shared/workspace-setup/repo-hook-settings-defaults'
import { useAppStore } from '@/store/index'
// updateRepo loads this on first use, which can outlast waitFor on a busy CI machine.
import '@/store/repos/repo-deferred-actions'
import { useSetupAgentStartupPolicy } from './use-setup-agent-startup-policy'

it('ends on the last pick when the choice is flipped faster than it saves', async () => {
  const repo: Repo = { id: 'r', path: '/r', displayName: 'r', badgeColor: '#666', addedAt: 1 }
  const answers: (() => void)[] = []
  let saved: Repo = repo
  vi.stubGlobal('api', {
    repos: {
      update: ({ updates }: { updates: Partial<Repo> }) =>
        new Promise<Repo>((resolve) => {
          answers.push(() => resolve((saved = { ...saved, ...updates })))
        })
    }
  })
  useAppStore.setState({ repos: [repo] })
  const { result } = renderHook(() =>
    useSetupAgentStartupPolicy({
      repoId: 'r',
      selectedRepo: useAppStore((state) => state.repos[0])
    })
  )

  act(() => result.current.changePolicy('wait-for-setup'))
  await vi.waitFor(() => expect(answers).toHaveLength(1))
  act(() => result.current.changePolicy('start-immediately'))
  act(() => result.current.changePolicy('wait-for-setup'))
  while (answers.length > 0) {
    await act(async () => answers.shift()?.())
  }

  expect(saved.hookSettings?.setupAgentStartupPolicy).toBe('wait-for-setup')
  expect(result.current.policy).toBe('wait-for-setup')
  vi.unstubAllGlobals()
})

it("saves a slow Create's own Wait choice after a switch to another project", async () => {
  const base = { displayName: 'r', badgeColor: '#666', addedAt: 1 }
  const a: Repo = { ...base, id: 'a', path: '/a' }
  const b: Repo = {
    ...base,
    id: 'b',
    path: '/b',
    hookSettings: {
      mode: 'auto',
      setupAgentStartupPolicy: 'wait-for-setup',
      scripts: { setup: '', archive: '' }
    }
  }
  const saved = new Map([a, b].map((repo) => [repo.id, repo]))
  vi.stubGlobal('api', {
    repos: {
      update: async ({ repoId, updates }: { repoId: string; updates: Partial<Repo> }) => {
        const repo = { ...saved.get(repoId)!, ...updates }
        saved.set(repoId, repo)
        return repo
      }
    }
  })
  useAppStore.setState({ repos: [a, b] })
  const { result, rerender } = renderHook(
    ({ repo }) => useSetupAgentStartupPolicy({ repoId: repo.id, selectedRepo: repo }),
    { initialProps: { repo: a } }
  )
  const saveOfSlowCreate = result.current.savePolicy
  rerender({ repo: b })

  await act(async () => expect(await saveOfSlowCreate()).toBe(true))

  expect(getRepoSetupAgentStartupPolicy(saved.get('a'))).toBe('start-immediately')
  vi.unstubAllGlobals()
})
