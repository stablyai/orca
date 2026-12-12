// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { HookCheckResult } from '@/runtime/repo-hooks/runtime-hooks-client'
import SetupScriptPromptCard from './SetupScriptPromptCard'
import { clearSetupScriptPromptInspectionCache } from './setup-script-prompt-inspection-cache'

const defaultHookCheckResult: HookCheckResult = {
  status: 'ok',
  hasHooks: false,
  hooks: null,
  mayNeedUpdate: false
}

const checkHooks = vi.hoisted(() =>
  vi.fn(
    async (
      _hostId?: string,
      _repoId?: string,
      _options?: { background?: boolean; signal?: AbortSignal }
    ): Promise<HookCheckResult> => ({
      status: 'ok',
      hasHooks: false,
      hooks: null,
      mayNeedUpdate: false
    })
  )
)

const inspectImports = vi.hoisted(() =>
  vi.fn(async (_hostId?: string, _repoId?: string, _options?: { signal?: AbortSignal }) => [
    { provider: 'package-manager', label: 'pnpm', setup: 'pnpm install', files: ['pnpm-lock.yaml'] }
  ])
)

vi.mock('@/runtime/repo-hooks/runtime-hooks-client', async (load) => ({
  ...(await load<object>()),
  checkRuntimeHooks: checkHooks,
  inspectRuntimeSetupScriptImports: inspectImports
}))

afterEach(() => {
  cleanup()
  clearSetupScriptPromptInspectionCache()
  checkHooks.mockReset()
  checkHooks.mockResolvedValue(defaultHookCheckResult)
  inspectImports.mockReset()
  inspectImports.mockResolvedValue([
    { provider: 'package-manager', label: 'pnpm', setup: 'pnpm install', files: ['pnpm-lock.yaml'] }
  ])
  useAppStore.setState(useAppStore.getInitialState(), true)
})

const repo: Repo = {
  id: 'r1',
  path: '/repo',
  displayName: 'repo',
  kind: 'git',
  badgeColor: '#888',
  addedAt: 1
}

it('keeps an edited setup script when the repo is checked again', async () => {
  useAppStore.setState({
    sidebarOpen: true,
    repos: [repo],
    activeRepoId: repo.id,
    settings: getDefaultSettings('/home')
  })
  render(
    <TooltipProvider>
      <SetupScriptPromptCard />
    </TooltipProvider>
  )
  const box = await screen.findByRole<HTMLTextAreaElement>('textbox')
  expect(box.value).toBe('pnpm install')
  expect(inspectImports).toHaveBeenCalledTimes(1)

  const edited = 'pnpm install && cp ../.env .env'
  fireEvent.change(box, { target: { value: edited } })
  act(() => {
    window.dispatchEvent(new Event('focus'))
  })
  await vi.waitFor(() => expect(inspectImports).toHaveBeenCalledTimes(2))
  await act(async () => {})
  expect(screen.getByRole<HTMLTextAreaElement>('textbox').value).toBe(edited)

  act(() => useAppStore.setState({ settings: getDefaultSettings('/home') }))
  await vi.waitFor(() => expect(inspectImports).toHaveBeenCalledTimes(3))
  await act(async () => {})
  expect(screen.getByRole<HTMLTextAreaElement>('textbox').value).toBe(edited)
})

it('caches inspection per execution host and repo across repo switches', async () => {
  const repoA: Repo = { ...repo, id: 'repo-a', path: '/repo-a', displayName: 'Repo A' }
  const repoB: Repo = { ...repo, id: 'repo-b', path: '/repo-b', displayName: 'Repo B' }
  const remoteRepoA: Repo = {
    ...repoA,
    executionHostId: toRuntimeExecutionHostId('env-remote')
  }
  const settings = getDefaultSettings('/home')

  useAppStore.setState({
    sidebarOpen: true,
    repos: [repoA, repoB, remoteRepoA],
    activeRepoId: repoA.id,
    settings
  })
  render(
    <TooltipProvider>
      <SetupScriptPromptCard />
    </TooltipProvider>
  )

  await screen.findByRole<HTMLTextAreaElement>('textbox')
  expect(checkHooks).toHaveBeenCalledTimes(1)
  expect(inspectImports).toHaveBeenCalledTimes(1)

  // Switch A -> B -> A -> B -> A: each repo is inspected once.
  act(() => useAppStore.setState({ activeRepoId: repoB.id }))
  await vi.waitFor(() => expect(inspectImports).toHaveBeenCalledTimes(2))
  expect(checkHooks).toHaveBeenCalledTimes(2)

  for (const nextId of [repoA.id, repoB.id, repoA.id]) {
    act(() => useAppStore.setState({ activeRepoId: nextId }))
    await act(async () => {})
  }
  expect(checkHooks).toHaveBeenCalledTimes(2)
  expect(inspectImports).toHaveBeenCalledTimes(2)

  // Same repo ID on another execution host uses a separate cache entry.
  act(() =>
    useAppStore.setState({
      activeRepoId: remoteRepoA.id,
      repos: [remoteRepoA, repoB]
    })
  )
  await vi.waitFor(() => expect(inspectImports).toHaveBeenCalledTimes(3))
  expect(checkHooks).toHaveBeenCalledTimes(3)
})

it('aborts in-flight inspection on repo switch before starting import inspection', async () => {
  const repoA: Repo = { ...repo, id: 'repo-a', path: '/repo-a', displayName: 'Repo A' }
  const repoB: Repo = { ...repo, id: 'repo-b', path: '/repo-b', displayName: 'Repo B' }
  const repoAHooksDeferred = Promise.withResolvers<HookCheckResult>()
  let repoASignal: AbortSignal | undefined

  checkHooks.mockImplementation((_hostId, repoId, options) => {
    if (repoId === repoA.id) {
      repoASignal = options?.signal
      return repoAHooksDeferred.promise
    }
    return Promise.resolve(defaultHookCheckResult)
  })

  useAppStore.setState({
    sidebarOpen: true,
    repos: [repoA, repoB],
    activeRepoId: repoA.id,
    settings: getDefaultSettings('/home')
  })
  render(
    <TooltipProvider>
      <SetupScriptPromptCard />
    </TooltipProvider>
  )

  await vi.waitFor(() => expect(checkHooks).toHaveBeenCalledTimes(1))
  expect(repoASignal?.aborted).toBe(false)

  // Leave repo A before its hook check finishes.
  act(() => useAppStore.setState({ activeRepoId: repoB.id }))
  expect(repoASignal?.aborted).toBe(true)

  // Resolving departed repo A's hook check must not start import inspection for repo A.
  repoAHooksDeferred.resolve(defaultHookCheckResult)
  await vi.waitFor(() => expect(inspectImports).toHaveBeenCalledTimes(1))
  await act(async () => {})
  expect(inspectImports).toHaveBeenCalledTimes(1)
  expect(inspectImports).toHaveBeenCalledWith(expect.any(String), repoB.id, expect.any(Object))
})

it('does not cache transient errors across repo switches', async () => {
  const repoA: Repo = { ...repo, id: 'repo-a', path: '/repo-a', displayName: 'Repo A' }
  const repoB: Repo = { ...repo, id: 'repo-b', path: '/repo-b', displayName: 'Repo B' }
  let repoACalls = 0
  checkHooks.mockImplementation(async (_hostId, repoId) => {
    if (repoId === repoA.id) {
      repoACalls += 1
      if (repoACalls === 1) {
        return { status: 'error', hasHooks: false, hooks: null, mayNeedUpdate: false }
      }
    }
    return defaultHookCheckResult
  })

  useAppStore.setState({
    sidebarOpen: true,
    repos: [repoA, repoB],
    activeRepoId: repoA.id,
    settings: getDefaultSettings('/home')
  })
  render(
    <TooltipProvider>
      <SetupScriptPromptCard />
    </TooltipProvider>
  )

  await vi.waitFor(() => expect(checkHooks).toHaveBeenCalledTimes(1))
  act(() => useAppStore.setState({ activeRepoId: repoB.id }))
  await vi.waitFor(() => expect(checkHooks).toHaveBeenCalledTimes(2))

  // Returning to repo A re-inspects instead of serving the transient error.
  act(() => useAppStore.setState({ activeRepoId: repoA.id }))
  await vi.waitFor(() => expect(checkHooks).toHaveBeenCalledTimes(3))
  await screen.findByRole<HTMLTextAreaElement>('textbox')
})
