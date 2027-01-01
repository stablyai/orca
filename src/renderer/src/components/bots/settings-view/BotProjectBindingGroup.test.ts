// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { makeTestBot } from '#shared/bots/core/bot.test-fixture'
import type { Bot } from '#shared/bot-types'
import type { Project } from '#shared/project/project-types'
import type { Repo } from '#shared/repository/repo-types'
import { setBotHostListing, stampBotHost } from '@/lib/bot-catalog-snapshot'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { BotProjectBindingGroup } from './BotProjectBindingGroup'

const initialState = useAppStore.getState()
const windowsHost = 'runtime:binding-test-windows'
const windowsEnvironment = 'binding-test-windows'
let rpcCalls: { selector: string; method: string }[] = []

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

function stubApi(projectAnswer: { projects: Project[] } | 'unreachable'): void {
  rpcCalls = []
  vi.stubGlobal('api', {
    runtime: {
      call: async () => ({ ok: true, result: { projects: [localProject] } })
    },
    runtimeEnvironments: {
      call: async (args: { selector: string; method: string }) => {
        rpcCalls.push({ selector: args.selector, method: args.method })
        if (args.method === 'status.get') {
          return createCompatibleRuntimeStatusResponse(windowsEnvironment)
        }
        if (args.method === 'project.list') {
          return args.selector === windowsEnvironment && projectAnswer !== 'unreachable'
            ? { ok: true, result: projectAnswer }
            : { ok: false, error: { code: 'remote_runtime_unavailable', message: 'Offline' } }
        }
        return { ok: false, error: { code: 'runtime_error', message: args.method } }
      }
    }
  })
}

function windowsBot(overrides: Partial<Parameters<typeof makeTestBot>[0]> = {}): Bot {
  return stampBotHost(windowsHost, makeTestBot({ id: 'bot-windows', ...overrides }))
}

function renderGroup(bot: Bot, update: (updates: unknown) => Promise<null> = async () => null) {
  return render(
    createElement(BotProjectBindingGroup, {
      bot,
      update: update as never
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
    repos: [localRepo, windowsRepo]
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  setBotHostListing({ hosts: [], updateNeeded: [] }, undefined, false)
  useAppStore.setState(initialState)
})

it('reads the bound project and its secrets from the bot host, not the merged local copy', async () => {
  stubApi({ projects: [windowsProject] })
  renderGroup(windowsBot({ projectId: windowsProject.id }))
  expect(await screen.findByRole('switch', { name: 'WINDOWS_SECRET' })).toBeTruthy()
  expect(screen.queryByRole('switch', { name: 'LOCAL_SECRET' })).toBeNull()
  expect(rpcCalls).toContainEqual({ selector: windowsEnvironment, method: 'project.list' })
})

it('shows projects unavailable and disables the picker when the host cannot answer', async () => {
  stubApi('unreachable')
  renderGroup(windowsBot())
  const trigger = await screen.findByRole('combobox')
  expect(trigger.textContent).toContain('Projects unavailable')
  expect((trigger as HTMLButtonElement).disabled).toBe(true)
})

it('shows projects unavailable when the bot host is offline', async () => {
  stubApi({ projects: [windowsProject] })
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
  expect(trigger.textContent).toContain('Projects unavailable')
  expect((trigger as HTMLButtonElement).disabled).toBe(true)
})

it('distinguishes a missing bound project from a standalone bot', async () => {
  stubApi({ projects: [] })
  renderGroup(windowsBot({ projectId: 'missing-project' }))
  const trigger = await screen.findByRole('combobox')
  expect(trigger.textContent).toContain('Bound project unavailable')
  expect(trigger.textContent).not.toContain('None (standalone)')
})

it('offers the bot host projects and saves the chosen project for that host', async () => {
  stubApi({ projects: [windowsProject] })
  const updates: unknown[] = []
  const update = async (change: unknown): Promise<null> => {
    updates.push(change)
    return null
  }
  renderGroup(windowsBot(), update)
  await waitFor(() =>
    expect((screen.getByRole('combobox') as HTMLButtonElement).disabled).toBe(false)
  )
  fireEvent.keyDown(screen.getByRole('combobox'), { key: 'ArrowDown' })
  expect(await screen.findAllByRole('option')).toHaveLength(2)
  expect(screen.queryByText('Local checkout')).toBeNull()
  expect(rpcCalls).toContainEqual({ selector: windowsEnvironment, method: 'project.list' })
  fireEvent.pointerUp(screen.getByRole('option', { name: /Windows checkout/ }))
  fireEvent.click(screen.getByRole('option', { name: /Windows checkout/ }))
  await waitFor(() =>
    expect(updates).toEqual([{ projectId: 'shared-project', projectSecretGrants: [] }])
  )
})
