// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { Repo } from '#shared/repository/repo-types'
import type { RepoHookSettings } from '#shared/workspace-setup/orca-yaml-hook-types'
import { useAppStore } from '@/store/index'
import { useSetupScript } from './use-setup-script'

afterEach(() => vi.unstubAllGlobals())

const repo = (settings: Partial<RepoHookSettings>, setup = 'make'): Repo => ({
  id: 'r',
  path: '/r',
  displayName: 'r',
  badgeColor: '#666',
  addedAt: 1,
  hookSettings: { mode: 'auto', scripts: { setup, archive: '' }, ...settings }
})

it('keeps the Run or Skip chosen for this script until the script or its run policy changes', async () => {
  vi.stubGlobal('api', {
    hooks: { check: async () => ({ status: 'ok', hasHooks: false, hooks: null }) }
  })
  const { result, rerender } = renderHook(
    (selectedRepo: Repo) =>
      useSetupScript({
        repoId: 'r',
        selectedRepo,
        executionHostId: 'local',
        runtimeEnvironmentId: null,
        support: 'supported',
        clientSettingsSupport: 'supported',
        enabled: true,
        initialChoice: null,
        isRestoredTarget: false,
        keepsChoice: false
      }),
    { initialProps: repo({}) }
  )
  await vi.waitFor(() => expect(result.current.resolvedSetupDecision).toBe('run'))
  const skip = () => act(() => result.current.setDecision('skip'))

  skip()
  rerender(repo({ setupAgentStartupPolicy: 'wait-for-setup' }))
  expect(result.current.resolvedSetupDecision).toBe('skip')

  // Create asks this after waiting for a save that may bring back another window's script.
  const pressed = result.current
  useAppStore.setState({ repos: [repo({})] })
  expect(pressed.isSetupChanged()).toBe(false)
  useAppStore.setState({ repos: [repo({ setupRunPolicy: 'ask' })] })
  expect(pressed.isSetupChanged()).toBe(true)
  useAppStore.setState({ repos: [repo({}, 'make all')] })
  expect(pressed.isSetupChanged()).toBe(true)

  rerender(repo({}, 'make all'))
  expect(result.current.resolvedSetupDecision).toBe('run')

  skip()
  rerender(repo({ setupRunPolicy: 'ask' }, 'make all'))
  expect(result.current.resolvedSetupDecision).toBeNull()
})

it('keeps the Skip picked for this project when a check for another one answers late', async () => {
  const lateAnswer = Promise.withResolvers<void>()
  const check = async ({ repoId, background }: { repoId: string; background?: boolean }) => {
    if (repoId === 'other') {
      // Its first check never answers, so Create has to ask.
      await (background ? new Promise(() => {}) : lateAnswer.promise)
    }
    return { status: 'ok', hasHooks: true, hooks: { scripts: { setup: `make ${repoId}` } } }
  }
  vi.stubGlobal('api', { hooks: { check } })
  const { result, rerender } = renderHook(
    (selectedRepo: Repo) =>
      useSetupScript({
        repoId: selectedRepo.id,
        selectedRepo,
        executionHostId: 'local',
        runtimeEnvironmentId: null,
        support: 'supported',
        clientSettingsSupport: 'supported',
        enabled: true,
        initialChoice: null,
        isRestoredTarget: false,
        keepsChoice: false
      }),
    { initialProps: { ...repo({ setupRunPolicy: 'ask' }, ''), id: 'other' } }
  )
  const create = result.current.recheck(() => false, true)
  rerender(repo({}, ''))
  await vi.waitFor(() => expect(result.current.setupConfig?.command).toBe('make r'))
  act(() => result.current.setDecision('skip'))

  lateAnswer.resolve()
  expect(await act(() => create)).toMatchObject({ needsChoice: true })
  expect(result.current.setupConfig?.command).toBe('make r')
  expect(result.current.resolvedSetupDecision).toBe('skip')
})

it('keeps the Skip picked during the first check unless that check finds another script', async () => {
  const answers = [Promise.withResolvers<string | null>(), Promise.withResolvers<string | null>()]
  let asked = 0
  const check = async () => {
    const setup = await answers[asked++].promise
    return { status: 'ok', hasHooks: setup !== null, hooks: setup && { scripts: { setup } } }
  }
  vi.stubGlobal('api', { hooks: { check } })
  const skipThenAnswer = async (index: number, setup: string | null, expected: string) => {
    const selectedRepo = repo({ commandSourcePolicy: 'run-both' })
    const { result } = renderHook(() =>
      useSetupScript({
        repoId: 'r',
        selectedRepo,
        executionHostId: 'local',
        runtimeEnvironmentId: null,
        support: 'supported',
        clientSettingsSupport: 'supported',
        enabled: true,
        initialChoice: null,
        isRestoredTarget: false,
        keepsChoice: false
      })
    )
    expect(result.current.shouldWaitForSetupCheck).toBe(true)
    act(() => result.current.setDecision('skip'))
    answers[index].resolve(setup)
    await vi.waitFor(() => expect(result.current.shouldWaitForSetupCheck).toBe(false))
    await vi.waitFor(() => expect(result.current.resolvedSetupDecision).toBe(expected))
  }
  await skipThenAnswer(0, null, 'skip')
  await skipThenAnswer(1, 'make shared', 'run')
})

it("asks Run or Skip for this machine's script exactly when the host will run it", async () => {
  const runtimeRow: Repo = {
    ...repo({ setupRunPolicy: 'ask' }, ''),
    executionHostId: 'runtime:env'
  }
  useAppStore.setState({ repos: [repo({}, 'make local'), runtimeRow] })
  const { result, rerender } = renderHook(
    (clientSettingsSupport: 'supported' | 'unsupported' | 'pending') =>
      useSetupScript({
        repoId: 'r',
        selectedRepo: runtimeRow,
        executionHostId: 'runtime:env',
        runtimeEnvironmentId: 'env',
        support: 'supported',
        clientSettingsSupport,
        enabled: true,
        initialChoice: null,
        isRestoredTarget: false,
        keepsChoice: false
      }),
    { initialProps: 'pending' }
  )
  expect(result.current.shouldWaitForSetupCheck).toBe(true)
  // Create settles a pending answer itself.
  expect(result.current.needsRecheck(true)).toBe(true)
  expect(await act(() => result.current.recheck(() => false, true))).toEqual({
    resolvedSetupDecision: null,
    needsChoice: true
  })
  expect(await act(() => result.current.recheck(() => false, false))).toEqual({
    resolvedSetupDecision: null,
    needsChoice: false
  })

  rerender('supported')
  expect(result.current).toMatchObject({
    setupConfig: { source: 'local', command: 'make local' },
    needsChoice: true
  })
  act(() => result.current.setDecision('run'))
  expect(result.current).toMatchObject({ needsChoice: false, resolvedSetupDecision: 'run' })
  const pressed = result.current
  act(() => useAppStore.setState({ repos: [repo({}, 'make other'), runtimeRow] }))
  expect(pressed.isSetupChanged()).toBe(true)

  rerender('unsupported')
  expect(result.current).toMatchObject({ setupConfig: null, needsChoice: false })
})
