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
        enabled: true,
        initialChoice: null,
        isRestoredTarget: false,
        keepsChoice: false
      }),
    { initialProps: { ...repo({ setupRunPolicy: 'ask' }, ''), id: 'other' } }
  )
  const create = result.current.recheck(() => false)
  rerender(repo({}, ''))
  await vi.waitFor(() => expect(result.current.setupConfig?.command).toBe('make r'))
  act(() => result.current.setDecision('skip'))

  lateAnswer.resolve()
  expect(await act(() => create)).toMatchObject({ needsChoice: true })
  expect(result.current.setupConfig?.command).toBe('make r')
  expect(result.current.resolvedSetupDecision).toBe('skip')
})

it("replaces a project's older answer with its newer one while another project is selected", async () => {
  const newer = Promise.withResolvers<void>()
  let opened = false
  const check = async ({ repoId, background }: { repoId: string; background?: boolean }) => {
    if (repoId === 'other' || (background && opened)) {
      return new Promise(() => {})
    }
    opened = true
    if (!background) {
      await newer.promise
    }
    const setup = background ? 'make old' : 'make new'
    return { status: 'ok', hasHooks: true, hooks: { scripts: { setup } } }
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
        enabled: true,
        initialChoice: null,
        isRestoredTarget: false,
        keepsChoice: false
      }),
    { initialProps: repo({}, '') }
  )
  await vi.waitFor(() => expect(result.current.setupConfig?.command).toBe('make old'))
  const create = result.current.recheck(() => false)
  rerender({ ...repo({}, ''), id: 'other' })
  newer.resolve()
  await act(() => create)
  expect(result.current.setupConfig).toBeNull()

  rerender(repo({}, ''))
  expect(result.current.setupConfig?.command).toBe('make new')
})
