// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { makeTestBot } from '#shared/bots/core/bot.test-fixture'
import type { Bot } from '#shared/bot-types'
import type { BotUpdateParams } from '#shared/rpc-contract/bots-params'
import type { Project } from '#shared/project/project-types'
import type { Repo } from '#shared/repository/repo-types'
import { updateBot } from '@/lib/bot-catalog'
import { setBotHostListing, stampBotHost } from '@/lib/bot-catalog-snapshot'
import { updateBotReporting } from './bot-update-reporting'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import {
  installSharedBotHostCatalog,
  sharedBotHostsAnswered
} from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { BotProjectBindingGroup } from './BotProjectBindingGroup'

vi.mock('sonner', () => ({ toast: { error: vi.fn(), info: vi.fn(), warning: vi.fn() } }))

const initialState = useAppStore.getState()
const windowsHost = 'runtime:binding-test-windows'
const windowsEnvironment = 'binding-test-windows'
const sharedHost = 'runtime:binding-test-shared'
const sharedEnvironment = 'binding-test-shared'
let rpcCalls: { selector: string; method: string; params?: unknown }[] = []
let stopSharedCatalog: (() => void) | null = null

const localProject: Project = {
  id: 'shared-project',
  displayName: 'Local checkout',
  badgeColor: '#737373',
  sourceRepoIds: ['repo-local'],
  config: { secretDeclarations: [{ name: 'LOCAL_SECRET' }] },
  createdAt: 1,
  updatedAt: 1
}

const windowsProject: Project = {
  id: 'shared-project',
  displayName: 'Windows checkout',
  badgeColor: '#2563eb',
  sourceRepoIds: ['repo-windows'],
  config: { secretDeclarations: [{ name: 'WINDOWS_SECRET' }] },
  createdAt: 1,
  updatedAt: 1
}

const localRepo: Repo = {
  id: 'repo-local',
  path: '/Users/me/orca',
  displayName: 'Local checkout',
  badgeColor: '#737373',
  addedAt: 1
}

const windowsRepo: Repo = {
  id: 'repo-windows',
  path: 'C:\\orca',
  displayName: 'Windows checkout',
  badgeColor: '#2563eb',
  addedAt: 1,
  executionHostId: windowsHost
}

const sharedRepo: Repo = {
  id: 'repo-shared',
  path: 'C:\\shared',
  displayName: 'Shared checkout',
  badgeColor: '#16a34a',
  addedAt: 1,
  executionHostId: sharedHost
}

type RuntimeRequest = { selector?: string; method: string; params?: unknown }

function stubApi(
  environmentAnswer: (args: RuntimeRequest) => unknown,
  localAnswer: (args: RuntimeRequest) => unknown = () => ({
    ok: true,
    result: { projects: [localProject] }
  })
): void {
  rpcCalls = []
  vi.stubGlobal('api', {
    runtime: {
      call: async (args: RuntimeRequest) => {
        rpcCalls.push({ selector: 'local', method: args.method, params: args.params })
        return localAnswer(args)
      }
    },
    runtimeEnvironments: {
      call: async (args: RuntimeRequest) => {
        rpcCalls.push({
          selector: args.selector ?? '',
          method: args.method,
          params: args.params
        })
        if (args.method === 'status.get') {
          return createCompatibleRuntimeStatusResponse(args.selector)
        }
        return environmentAnswer(args)
      }
    }
  })
}

function stubProjectList(projectAnswer: { projects: Project[] } | 'unreachable'): void {
  stubApi((args) => {
    if (args.method !== 'project.list') {
      return { ok: false, error: { code: 'runtime_error', message: args.method } }
    }
    return args.selector === windowsEnvironment && projectAnswer !== 'unreachable'
      ? { ok: true, result: projectAnswer }
      : { ok: false, error: { code: 'remote_runtime_unavailable', message: 'Offline' } }
  })
}

async function installSharedHosts(): Promise<void> {
  const state = {
    sharing: true,
    hosts: [
      {
        environmentId: sharedEnvironment,
        shareId: 'share-1',
        botId: 'bot-shared',
        botName: 'Shared bot',
        ownerName: 'Owner',
        link: 'live' as const,
        holds: false,
        held: []
      }
    ],
    requests: []
  }
  Reflect.set(window.api, 'sharedBotHosts', {
    list: async () => state,
    onChanged: (listener: (next: typeof state) => void) => {
      listener(state)
      return () => {}
    }
  })
  stopSharedCatalog = installSharedBotHostCatalog()
  await sharedBotHostsAnswered()
}

function windowsBot(overrides: Partial<Parameters<typeof makeTestBot>[0]> = {}): Bot {
  return stampBotHost(windowsHost, makeTestBot({ id: 'bot-windows', ...overrides }))
}

function sharedBot(overrides: Partial<Parameters<typeof makeTestBot>[0]> = {}): Bot {
  return stampBotHost(sharedHost, makeTestBot({ id: 'bot-shared', ...overrides }))
}

function triggerDisabled(element: HTMLElement): boolean {
  if (!(element instanceof HTMLButtonElement)) {
    throw new Error('Expected the project picker trigger to be a button')
  }
  return element.disabled
}

function renderGroup(
  bot: Bot,
  update: (updates: BotUpdateParams['updates']) => Promise<Bot | null> = async () => null
) {
  return render(
    createElement(BotProjectBindingGroup, {
      bot,
      update
    })
  )
}

beforeEach(() => {
  useAppStore.setState({
    ...initialState,
    projects: [localProject],
    projectHostSetups: [
      {
        id: 'setup-local',
        projectId: localProject.id,
        hostId: 'local',
        repoId: localRepo.id,
        path: localRepo.path,
        displayName: localRepo.displayName,
        setupState: 'ready',
        setupMethod: 'legacy-repo',
        createdAt: 1,
        updatedAt: 1
      },
      {
        id: 'setup-shared',
        projectId: localProject.id,
        hostId: sharedHost,
        repoId: sharedRepo.id,
        path: sharedRepo.path,
        displayName: sharedRepo.displayName,
        setupState: 'ready',
        setupMethod: 'legacy-repo',
        createdAt: 1,
        updatedAt: 1
      },
      {
        id: 'setup-windows',
        projectId: windowsProject.id,
        hostId: windowsHost,
        repoId: windowsRepo.id,
        path: windowsRepo.path,
        displayName: windowsRepo.displayName,
        setupState: 'ready',
        setupMethod: 'legacy-repo',
        createdAt: 1,
        updatedAt: 1
      }
    ],
    repos: [localRepo, sharedRepo, windowsRepo]
  })
})

afterEach(() => {
  stopSharedCatalog?.()
  stopSharedCatalog = null
  cleanup()
  vi.unstubAllGlobals()
  setBotHostListing({ hosts: [], updateNeeded: [] }, undefined, false)
  useAppStore.setState(initialState)
})

it('reads the bound project and its secrets from the bot host, not the merged local copy', async () => {
  stubProjectList({ projects: [windowsProject] })
  renderGroup(windowsBot({ projectId: windowsProject.id }))
  expect(await screen.findByRole('switch', { name: 'WINDOWS_SECRET' })).toBeTruthy()
  expect(screen.queryByRole('switch', { name: 'LOCAL_SECRET' })).toBeNull()
  expect(rpcCalls).toContainEqual({
    selector: windowsEnvironment,
    method: 'project.list',
    params: undefined
  })
})

it('shows projects unavailable and disables the picker when the host cannot answer', async () => {
  stubProjectList('unreachable')
  renderGroup(windowsBot({ projectId: windowsProject.id }))
  const trigger = await screen.findByRole('combobox')
  await waitFor(() => expect(trigger.textContent).toContain('Projects unavailable'))
  expect(triggerDisabled(trigger)).toBe(true)
})

it('shows projects unavailable when the bot host is offline', async () => {
  stubProjectList({ projects: [windowsProject] })
  setBotHostListing(
    {
      hosts: [
        { hostId: 'local', state: 'live' },
        { hostId: windowsHost, state: 'offline' }
      ],
      updateNeeded: []
    },
    undefined,
    true
  )
  renderGroup(windowsBot({ projectId: windowsProject.id }))
  const trigger = await screen.findByRole('combobox')
  await waitFor(() => expect(trigger.textContent).toContain('Projects unavailable'))
  expect(triggerDisabled(trigger)).toBe(true)
})

it('keeps an unbound offline bot standalone and read-only', async () => {
  stubProjectList({ projects: [windowsProject] })
  setBotHostListing(
    {
      hosts: [
        { hostId: 'local', state: 'live' },
        { hostId: windowsHost, state: 'offline' }
      ],
      updateNeeded: []
    },
    undefined,
    true
  )
  renderGroup(windowsBot())
  const trigger = await screen.findByRole('combobox')
  expect(trigger.textContent).toContain('None (standalone)')
  expect(triggerDisabled(trigger)).toBe(true)
})

it('distinguishes a missing bound project from a standalone bot', async () => {
  stubProjectList({ projects: [] })
  renderGroup(windowsBot({ projectId: 'missing-project' }))
  const trigger = await screen.findByRole('combobox')
  await waitFor(() => expect(trigger.textContent).toContain('Bound project unavailable'))
  expect(trigger.textContent).not.toContain('None (standalone)')
})

it('offers the bot host projects and saves the chosen project for that host', async () => {
  stubProjectList({ projects: [windowsProject] })
  const updates: BotUpdateParams['updates'][] = []
  const update = async (change: BotUpdateParams['updates']): Promise<null> => {
    updates.push(change)
    return null
  }
  renderGroup(windowsBot(), update)
  await waitFor(() => expect(triggerDisabled(screen.getByRole('combobox'))).toBe(false))
  fireEvent.keyDown(screen.getByRole('combobox'), { key: 'ArrowDown' })
  expect(await screen.findAllByRole('option')).toHaveLength(2)
  expect(screen.queryByText('Local checkout')).toBeNull()
  expect(rpcCalls).toContainEqual({
    selector: windowsEnvironment,
    method: 'project.list',
    params: undefined
  })
  fireEvent.pointerUp(screen.getByRole('option', { name: /Windows checkout/ }))
  fireEvent.click(screen.getByRole('option', { name: /Windows checkout/ }))
  await waitFor(() =>
    expect(updates).toEqual([{ projectId: 'shared-project', projectSecretGrants: [] }])
  )
})

it('does not use merged local metadata or offer edits for a shared host binding', async () => {
  stubApi(() => ({ ok: false, error: { code: 'forbidden', message: 'Teammate refused' } }))
  await installSharedHosts()
  const updates: BotUpdateParams['updates'][] = []
  renderGroup(sharedBot({ projectId: localProject.id }), async (change) => {
    updates.push(change)
    return null
  })
  const trigger = await screen.findByRole('combobox')
  await waitFor(() => expect(trigger.textContent).toContain('Projects unavailable'))
  expect(triggerDisabled(trigger)).toBe(true)
  expect(screen.queryByRole('switch', { name: 'LOCAL_SECRET' })).toBeNull()
  expect(rpcCalls).toEqual([])
  expect(updates).toEqual([])
})

it('does not misreport a custom shared host project id as missing or derive candidates', async () => {
  stubApi(() => ({ ok: false, error: { code: 'forbidden', message: 'Teammate refused' } }))
  await installSharedHosts()
  renderGroup(sharedBot({ projectId: 'custom-shared-project' }))
  const trigger = await screen.findByRole('combobox')
  await waitFor(() => expect(trigger.textContent).toContain('Projects unavailable'))
  expect(trigger.textContent).not.toContain('Bound project unavailable')
  expect(triggerDisabled(trigger)).toBe(true)
  expect(rpcCalls).toEqual([])
})

it('shows an unbound shared host bot as standalone but read-only', async () => {
  stubApi(() => ({ ok: false, error: { code: 'forbidden', message: 'Teammate refused' } }))
  await installSharedHosts()
  renderGroup(sharedBot())
  const trigger = await screen.findByRole('combobox')
  await waitFor(() => expect(trigger.textContent).toContain('None (standalone)'))
  expect(triggerDisabled(trigger)).toBe(true)
  expect(rpcCalls).toEqual([])
})

it('reads a local bot host project catalog through the local runtime', async () => {
  useAppStore.setState({
    ...initialState,
    projects: [],
    projectHostSetups: [],
    repos: []
  })
  const localHostProject: Project = {
    ...localProject,
    id: 'local-host-project',
    displayName: 'Local host checkout',
    config: { secretDeclarations: [{ name: 'LOCAL_HOST_SECRET' }] }
  }
  stubApi(
    () => ({ ok: false, error: { code: 'runtime_error', message: 'Unexpected host call' } }),
    (args) =>
      args.method === 'project.list'
        ? { ok: true, result: { projects: [localHostProject] } }
        : { ok: false, error: { code: 'runtime_error', message: args.method } }
  )
  renderGroup(makeTestBot({ id: 'bot-local', projectId: localHostProject.id }))
  expect(await screen.findByRole('switch', { name: 'LOCAL_HOST_SECRET' })).toBeTruthy()
  expect(rpcCalls).toContainEqual({
    selector: 'local',
    method: 'project.list',
    params: undefined
  })
})

it('shows loading and disables the picker until the bot host answers', async () => {
  let resolveCatalog: (answer: { ok: true; result: { projects: Project[] } }) => void = () => {}
  const pending = new Promise<{ ok: true; result: { projects: Project[] } }>((resolve) => {
    resolveCatalog = resolve
  })
  stubApi((args) =>
    args.method === 'project.list'
      ? pending
      : { ok: false, error: { code: 'runtime_error', message: args.method } }
  )
  renderGroup(windowsBot({ projectId: windowsProject.id }))
  const trigger = screen.getByRole('combobox')
  expect(trigger.textContent).toContain('Loading projects…')
  expect(triggerDisabled(trigger)).toBe(true)
  await act(async () => {
    resolveCatalog({ ok: true, result: { projects: [windowsProject] } })
  })
  expect(await screen.findByRole('switch', { name: 'WINDOWS_SECRET' })).toBeTruthy()
  expect(triggerDisabled(trigger)).toBe(false)
})

it('does not let a late host response overwrite the newly selected bot host', async () => {
  const hostA = 'binding-test-a'
  const hostB = 'binding-test-b'
  const projectA: Project = {
    ...windowsProject,
    id: 'project-a',
    displayName: 'Checkout A',
    config: { secretDeclarations: [{ name: 'SECRET_A' }] }
  }
  const projectB: Project = {
    ...windowsProject,
    id: 'project-b',
    displayName: 'Checkout B',
    config: { secretDeclarations: [{ name: 'SECRET_B' }] }
  }
  let resolveA: (answer: { ok: true; result: { projects: Project[] } }) => void = () => {}
  const pendingA = new Promise<{ ok: true; result: { projects: Project[] } }>((resolve) => {
    resolveA = resolve
  })
  stubApi((args) => {
    if (args.method !== 'project.list') {
      return { ok: false, error: { code: 'runtime_error', message: args.method } }
    }
    return args.selector === hostA
      ? pendingA
      : args.selector === hostB
        ? { ok: true, result: { projects: [projectB] } }
        : { ok: false, error: { code: 'remote_runtime_unavailable', message: 'Offline' } }
  })
  const botA = stampBotHost(
    `runtime:${hostA}`,
    makeTestBot({ id: 'bot-a', projectId: 'project-a' })
  )
  const botB = stampBotHost(
    `runtime:${hostB}`,
    makeTestBot({ id: 'bot-b', projectId: 'project-b' })
  )
  const { rerender } = render(
    createElement(BotProjectBindingGroup, { bot: botA, update: async () => null })
  )
  expect(screen.getByRole('combobox').textContent).toContain('Loading projects…')
  rerender(createElement(BotProjectBindingGroup, { bot: botB, update: async () => null }))
  expect(await screen.findByRole('switch', { name: 'SECRET_B' })).toBeTruthy()
  await act(async () => {
    resolveA({ ok: true, result: { projects: [projectA] } })
  })
  expect(screen.queryByRole('switch', { name: 'SECRET_A' })).toBeNull()
  expect(screen.getByRole('switch', { name: 'SECRET_B' })).toBeTruthy()
})

it('routes a saved project through the real bot update call to the bot host', async () => {
  const bot = windowsBot()
  const updated = { ...bot, projectId: windowsProject.id, projectSecretGrants: [] }
  stubApi((args) => {
    if (args.method === 'project.list') {
      return { ok: true, result: { projects: [windowsProject] } }
    }
    if (args.method === 'bots.update') {
      return { ok: true, result: { bot: updated } }
    }
    if (args.method === 'bots.list') {
      return { ok: true, result: { bots: [updated] } }
    }
    return { ok: false, error: { code: 'runtime_error', message: args.method } }
  })
  const errors: unknown[] = []
  const update = async (updates: BotUpdateParams['updates']): Promise<Bot | null> => {
    try {
      return await updateBot(bot, updates)
    } catch (error) {
      errors.push(error)
      return null
    }
  }
  renderGroup(bot, update)
  await waitFor(() => expect(triggerDisabled(screen.getByRole('combobox'))).toBe(false))
  fireEvent.keyDown(screen.getByRole('combobox'), { key: 'ArrowDown' })
  await screen.findAllByRole('option')
  fireEvent.pointerUp(screen.getByRole('option', { name: /Windows checkout/ }))
  fireEvent.click(screen.getByRole('option', { name: /Windows checkout/ }))
  await waitFor(() =>
    expect(rpcCalls).toContainEqual({
      selector: windowsEnvironment,
      method: 'bots.update',
      params: {
        botId: bot.id,
        updates: { projectId: windowsProject.id, projectSecretGrants: [] }
      }
    })
  )
  expect(errors).toEqual([])
  expect(rpcCalls.some((call) => call.selector === 'local' && call.method === 'bots.update')).toBe(
    false
  )
})

it('surfaces a refused bot-host save without falling back to the local host', async () => {
  const bot = windowsBot()
  stubApi((args) => {
    if (args.method === 'project.list') {
      return { ok: true, result: { projects: [windowsProject] } }
    }
    if (args.method === 'bots.update') {
      return {
        ok: false,
        error: {
          code: 'forbidden',
          message: 'Only your owner changes your Who can ask or permissions, in Orca.'
        }
      }
    }
    return { ok: false, error: { code: 'runtime_error', message: args.method } }
  })
  const errors: unknown[] = []
  const update = async (updates: BotUpdateParams['updates']): Promise<Bot | null> => {
    try {
      return await updateBot(bot, updates)
    } catch (error) {
      errors.push(error)
      return null
    }
  }
  renderGroup(bot, update)
  await waitFor(() => expect(triggerDisabled(screen.getByRole('combobox'))).toBe(false))
  fireEvent.keyDown(screen.getByRole('combobox'), { key: 'ArrowDown' })
  await screen.findAllByRole('option')
  fireEvent.pointerUp(screen.getByRole('option', { name: /Windows checkout/ }))
  fireEvent.click(screen.getByRole('option', { name: /Windows checkout/ }))
  await waitFor(() => expect(errors).toHaveLength(1))
  expect(String(errors[0])).toContain('Only your owner')
  expect(rpcCalls).toContainEqual({
    selector: windowsEnvironment,
    method: 'bots.update',
    params: {
      botId: bot.id,
      updates: { projectId: windowsProject.id, projectSecretGrants: [] }
    }
  })
  expect(rpcCalls.some((call) => call.selector === 'local' && call.method === 'bots.update')).toBe(
    false
  )
})

it('treats an unroutable bot host as unavailable instead of throwing', async () => {
  stubApi(() => ({ ok: true, result: {} }))
  renderGroup(
    stampBotHost('ssh:unroutable', makeTestBot({ id: 'bot-ssh', projectId: localProject.id }))
  )
  const trigger = await screen.findByRole('combobox')
  await waitFor(() => expect(trigger.textContent).toContain('Projects unavailable'))
  expect(triggerDisabled(trigger)).toBe(true)
  expect(rpcCalls).toEqual([])
})

it('keeps an unroutable-host save rejected without falling back to the local host', async () => {
  stubApi(() => ({ ok: true, result: {} }))
  const bot = stampBotHost('ssh:unroutable', makeTestBot({ id: 'bot-ssh' }))
  await expect(
    updateBotReporting(bot, { projectId: localProject.id, projectSecretGrants: [] })
  ).resolves.toBeNull()
  expect(rpcCalls).toEqual([])
})
