// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { Repo } from '#shared/repository/repo-types'
import { useSetupScript } from './use-setup-script'

afterEach(() => vi.unstubAllGlobals())

const askRepo = (id: string): Repo => ({
  id,
  path: `/${id}`,
  displayName: id,
  badgeColor: '#666',
  addedAt: 1,
  hookSettings: { mode: 'auto', setupRunPolicy: 'ask', scripts: { setup: '', archive: '' } }
})

it('takes a failed setup check for no answer: Create asks again, and a known script stays', async () => {
  const answer = { status: 'ok', hasHooks: true, hooks: { scripts: { setup: 'make' } } }
  const check = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(answer)
  vi.stubGlobal('api', { hooks: { check } })
  const selectedRepo = askRepo('r')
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
  expect(result.current.needsRecheck).toBe(false)
})

it("leaves the selected project's script and choice alone when another one's Create check answers late", async () => {
  let answerCreate = (_answer: unknown): void => {}
  const check = vi.fn(({ repoId, background }: { repoId: string; background?: boolean }) => {
    if (repoId === 'a') {
      return background
        ? Promise.reject(new Error('offline'))
        : new Promise((resolve) => (answerCreate = resolve))
    }
    return Promise.resolve({
      status: 'ok',
      hasHooks: true,
      hooks: { scripts: { setup: 'make b' } }
    })
  })
  vi.stubGlobal('api', { hooks: { check } })
  const { result, rerender } = renderHook(
    (repoId: string) =>
      useSetupScript({
        repoId,
        selectedRepo: askRepo(repoId),
        executionHostId: 'local',
        runtimeEnvironmentId: null,
        support: 'supported',
        enabled: true,
        initialChoice: null,
        keepsChoice: false
      }),
    { initialProps: 'a' }
  )
  const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve)))
  await settle()
  const created = result.current.recheck(() => false)
  rerender('b')
  await settle()
  act(() => result.current.setDecision('skip'))

  answerCreate({ status: 'ok', hasHooks: true, hooks: { scripts: { setup: 'make a' } } })
  await settle()
  expect((await created)?.needsChoice).toBe(true)
  expect(result.current.setupConfig?.command).toBe('make b')
  expect(result.current.decision).toBe('skip')
})
