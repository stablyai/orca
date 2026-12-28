// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { Repo } from '#shared/repository/repo-types'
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

it("never writes another project's value when a slow Create saves after a switch", async () => {
  const update = vi.fn(() => new Promise<Repo>(() => {}))
  vi.stubGlobal('api', { repos: { update } })
  const base = { displayName: 'r', badgeColor: '#666', addedAt: 1 }
  const quick: Repo = { ...base, id: 'quick', path: '/quick' }
  const waiting: Repo = {
    ...base,
    id: 'waiting',
    path: '/waiting',
    hookSettings: {
      mode: 'auto',
      setupAgentStartupPolicy: 'wait-for-setup',
      scripts: { setup: '', archive: '' }
    }
  }
  useAppStore.setState({ repos: [quick, waiting] })
  const { result, rerender } = renderHook(
    ({ repo }) => useSetupAgentStartupPolicy({ repoId: repo.id, selectedRepo: repo }),
    { initialProps: { repo: quick } }
  )
  const saveOfSlowCreate = result.current.savePolicy
  rerender({ repo: waiting })

  // The old code starts a write here and waits for it.
  const saved = await Promise.race([
    saveOfSlowCreate(),
    vi.waitFor(() => expect(update).toHaveBeenCalled()).catch(() => undefined)
  ])

  expect(result.current.policy).toBe('wait-for-setup')
  expect(update).not.toHaveBeenCalled()
  expect(saved).toBe(true)
  vi.unstubAllGlobals()
})
