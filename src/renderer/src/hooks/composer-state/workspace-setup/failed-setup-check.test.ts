// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { Repo } from '#shared/repository/repo-types'
import { useSetupScript } from './use-setup-script'

afterEach(() => vi.unstubAllGlobals())

it('takes a failed setup check for no answer: Create asks again, and a known script stays', async () => {
  const answer = { status: 'ok', hasHooks: true, hooks: { scripts: { setup: 'make' } } }
  const check = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(answer)
  vi.stubGlobal('api', { hooks: { check } })
  const selectedRepo: Repo = {
    id: 'r',
    path: '/r',
    displayName: 'r',
    badgeColor: '#666',
    addedAt: 1,
    hookSettings: { mode: 'auto', setupRunPolicy: 'ask', scripts: { setup: '', archive: '' } }
  }
  const { result, rerender } = renderHook(
    (runtimeEnvironmentId: string) =>
      useSetupScript({
        repoId: 'r',
        selectedRepo,
        executionHostId: 'local',
        runtimeEnvironmentId,
        support: 'supported',
        enabled: true,
        initialChoice: null,
        keepsChoice: false
      }),
    { initialProps: 'first' }
  )
  const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve)))
  await settle()

  expect(result.current.needsRecheck).toBe(true)
  const setup = await act(() => result.current.recheck(() => false))
  expect(setup?.needsChoice).toBe(true)

  act(() => result.current.setDecision('skip'))
  check.mockRejectedValue(new Error('offline'))
  rerender('later')
  await settle()
  expect(result.current.setupConfig?.command).toBe('make')
  expect(result.current.decision).toBe('skip')
})
