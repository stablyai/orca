// @vitest-environment happy-dom
// A bot on another computer must show the project as that computer knows it: twin projects share
// an id across hosts, and this computer's copy has its own name and secret declarations.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Bot } from '#shared/bot-types'
import type { Project } from '#shared/project/project-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { clearRuntimeCompatibilityCache } from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { setBotHostListing, stampBotHost } from '@/lib/bot-catalog-snapshot'
import { noteBotHostCameBack } from '@/lib/bot-host-link-read'
import { noteBotHostCameBack } from '@/lib/bot-host-link-read'
import { useAppStore } from '@/store'
import { BotProjectBindingGroup } from './BotProjectBindingGroup'

const REMOTE_HOST = toRuntimeExecutionHostId('studio')

const initialProjects = useAppStore.getState().projects
const initialRepos = useAppStore.getState().repos

const baseBot = (overrides: Partial<Bot> = {}): Bot => ({
  id: 'bot-release',
  name: 'Release notes',
  hostId: LOCAL_EXECUTION_HOST_ID,
  folder: 'release-notes',
  folderWorkspaceId: 'fw-release',
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: false, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: {},
  google: true,
  skillProjects: [],
  chatSessionId: null,
  createdAt: 1,
  updatedAt: 1,
  ...overrides
})

const bot = (overrides: Partial<Bot> = {}): Bot => stampBotHost(REMOTE_HOST, baseBot(overrides))
const localBot = (overrides: Partial<Bot> = {}): Bot =>
  stampBotHost(LOCAL_EXECUTION_HOST_ID, baseBot(overrides))

const project = (
  id: string,
  displayName: string,
  secrets: readonly { name: string; description?: string }[] = []
): Project => ({
  id,
  displayName,
  badgeColor: '#737373',
  sourceRepoIds: [],
  createdAt: 1,
  updatedAt: 1,
  config: secrets.length > 0 ? { secretDeclarations: [...secrets] } : undefined
})

type Call = { method: string; params?: unknown }

// This computer's runtime: its merged store and its project list both carry the local twin.
function stubLocalRuntime(projects: Project[], calls: Call[] = []): void {
  vi.stubGlobal('api', {
    runtime: {
      call: async ({ method, params }: { method: string; params?: unknown }) => {
        calls.push({ method, params })
        if (method === 'project.list') {
          return { ok: true, result: { projects } }
        }
        return { ok: false, error: { code: 'runtime_error', message: method } }
      }
    }
  })
}

// The paired host: reachable unless `catalog` is 'failing', with its own project list.
function stubRemoteHost(
  environmentId: string,
  catalog: readonly Project[] | 'failing',
  calls: Call[] = []
): void {
  vi.stubGlobal('api', {
    runtime: {
      call: async ({ method, params }: { method: string; params?: unknown }) => {
        calls.push({ method, params })
        return { ok: false, error: { code: 'runtime_error', message: method } }
      }
    },
    runtimeEnvironments: {
      call: async ({
        selector,
        method,
        params
      }: {
        selector: string
        method: string
        params?: unknown
      }) => {
        calls.push({ method, params })
        if (method === 'status.get') {
          return catalog === 'failing'
            ? { ok: false, error: { code: 'runtime_unavailable', message: selector } }
            : createCompatibleRuntimeStatusResponse(environmentId)
        }
        if (method === 'project.list') {
          return catalog === 'failing'
            ? { ok: false, error: { code: 'runtime_unavailable', message: selector } }
            : { ok: true, result: { projects: catalog } }
        }
        return { ok: false, error: { code: 'runtime_error', message: method } }
      }
    }
  })
}

function setLocalCatalog(projects: Project[]): void {
  useAppStore.setState({ projects, repos: [] })
}

function setHostState(hostId: ExecutionHostId, state: 'live' | 'offline'): void {
  setBotHostListing({
    hosts: [
      { hostId: LOCAL_EXECUTION_HOST_ID, state: 'live' },
      { hostId, state }
    ],
    updateNeeded: []
  })
}

function mount(botValue: Bot, update = vi.fn(async () => null)) {
  render(<BotProjectBindingGroup bot={botValue} update={update} />)
  return {
    update,
    trigger: () => screen.getByRole('combobox', { name: 'Project' }) as HTMLButtonElement
  }
}

beforeEach(() => {
  clearRuntimeCompatibilityCache()
  setBotHostListing({
    hosts: [{ hostId: LOCAL_EXECUTION_HOST_ID, state: 'live' }],
    updateNeeded: []
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  useAppStore.setState({ projects: initialProjects, repos: initialRepos })
  clearRuntimeCompatibilityCache()
})

it('shows the project name from the bot’s own host, not this computer’s twin', async () => {
  setLocalCatalog([project('shared', 'Local payments')])
  const localCalls: Call[] = []
  stubLocalRuntime([project('shared', 'Local payments')], localCalls)
  const remoteCalls: Call[] = []
  stubRemoteHost('studio', [project('shared', 'Studio payments')], remoteCalls)

  const { trigger } = mount(bot({ projectId: 'shared' }))

  await waitFor(() => expect(trigger().textContent).toContain('Studio payments'))
  expect(trigger().textContent).not.toContain('Local payments')
  expect(remoteCalls.some((call) => call.method === 'project.list')).toBe(true)
  // The local runtime is never asked for the remote bot's choices.
  expect(localCalls).toEqual([])
})

it('shows the host’s secret declarations, not this computer’s for the same project id', async () => {
  setLocalCatalog([project('shared', 'Local payments', [{ name: 'LOCAL_DEPLOY_KEY' }])])
  stubLocalRuntime([project('shared', 'Local payments', [{ name: 'LOCAL_DEPLOY_KEY' }])])
  stubRemoteHost('studio', [
    project('shared', 'Studio payments', [
      { name: 'STUDIO_DEPLOY_KEY', description: 'Deploy key stored on the studio Mac' }
    ])
  ])

  const { trigger } = mount(
    bot({ projectId: 'shared', projectSecretGrants: ['STUDIO_DEPLOY_KEY'] })
  )

  const remoteSwitch = await screen.findByRole('switch', { name: 'STUDIO_DEPLOY_KEY' })
  expect(trigger().textContent).toContain('Studio payments')
  expect(remoteSwitch.getAttribute('aria-checked')).toBe('true')
  expect(remoteSwitch.hasAttribute('disabled')).toBe(false)
  expect(screen.getByText('Deploy key stored on the studio Mac')).toBeTruthy()
  expect(screen.queryByRole('switch', { name: 'LOCAL_DEPLOY_KEY' })).toBeNull()
  expect(screen.queryByText('LOCAL_DEPLOY_KEY')).toBeNull()
})

it('shows a bound project missing from the host catalog as unavailable, not standalone', async () => {
  setLocalCatalog([project('shared', 'Local payments')])
  stubLocalRuntime([project('shared', 'Local payments')])
  stubRemoteHost('studio', [project('other', 'Studio website')])

  const { trigger } = mount(bot({ projectId: 'shared' }))

  await waitFor(() => expect(trigger().textContent).toContain('Project unavailable'))
  expect(trigger().textContent).not.toContain('None (standalone)')
  expect(trigger().textContent).not.toContain('Local payments')
  // The binding can still be changed to a project the host does know.
  expect(trigger().hasAttribute('disabled')).toBe(false)

  fireEvent.click(trigger())
  const missing = await screen.findByRole('option', { name: 'Project unavailable' })
  expect(missing.getAttribute('aria-disabled')).toBe('true')
  expect(await screen.findByRole('option', { name: 'Studio website' })).toBeTruthy()
  expect(screen.queryByRole('option', { name: 'Local payments' })).toBeNull()
  expect(screen.getByRole('option', { name: 'None (standalone)' })).toBeTruthy()
})

it('shows an unbound bot as standalone', async () => {
  setLocalCatalog([project('shared', 'Local payments')])
  stubRemoteHost('studio', [project('shared', 'Studio payments')])

  const { trigger } = mount(bot({ projectId: undefined }))

  await waitFor(() => expect(trigger().textContent).toContain('None (standalone)'))
  expect(trigger().hasAttribute('disabled')).toBe(false)
})

it('disables changes when the host catalog cannot be loaded, leaving no stale choices', async () => {
  setLocalCatalog([project('shared', 'Local payments', [{ name: 'LOCAL_DEPLOY_KEY' }])])
  stubLocalRuntime([project('shared', 'Local payments', [{ name: 'LOCAL_DEPLOY_KEY' }])])
  stubRemoteHost('studio', 'failing')

  const { trigger } = mount(bot({ projectId: 'shared' }))

  await waitFor(() => expect(trigger().textContent).toContain('Project unavailable'))
  await waitFor(() => expect(trigger().hasAttribute('disabled')).toBe(true))
  expect(trigger().textContent).not.toContain('None (standalone)')
  expect(trigger().textContent).not.toContain('Local payments')
  expect(screen.queryByRole('switch', { name: 'LOCAL_DEPLOY_KEY' })).toBeNull()
})

it('disables changes while the host is known offline, without offering local projects', async () => {
  setLocalCatalog([project('shared', 'Local payments', [{ name: 'LOCAL_DEPLOY_KEY' }])])
  stubLocalRuntime([project('shared', 'Local payments', [{ name: 'LOCAL_DEPLOY_KEY' }])])
  const remoteCalls: Call[] = []
  stubRemoteHost('studio', [project('shared', 'Studio payments')], remoteCalls)
  setHostState(REMOTE_HOST, 'offline')

  const { trigger } = mount(bot({ projectId: 'shared' }))

  await waitFor(() => expect(trigger().hasAttribute('disabled')).toBe(true))
  expect(trigger().textContent).toContain('Project unavailable')
  expect(trigger().textContent).not.toContain('Local payments')
  expect(screen.queryByRole('switch', { name: 'LOCAL_DEPLOY_KEY' })).toBeNull()
  expect(remoteCalls).toEqual([])
})

it('reads this computer’s own project list for a bot that runs here', async () => {
  const local = project('shared', 'Local payments', [{ name: 'LOCAL_DEPLOY_KEY' }])
  setLocalCatalog([local])
  const localCalls: Call[] = []
  stubLocalRuntime([local], localCalls)

  const { trigger } = mount(
    localBot({ projectId: 'shared', projectSecretGrants: ['LOCAL_DEPLOY_KEY'] })
  )

  await waitFor(() => expect(trigger().textContent).toContain('Local payments'))
  expect(screen.getByRole('switch', { name: 'LOCAL_DEPLOY_KEY' })).toBeTruthy()
  expect(localCalls.some((call) => call.method === 'project.list')).toBe(true)
})

it('re-reads the host catalog after a stream recovery while the host stays live', async () => {
  let answerFirst: ((value: unknown) => void) | undefined
  let listCalls = 0
  vi.stubGlobal('api', {
    runtime: {
      call: async ({ method }: { method: string }) => ({
        ok: false,
        error: { code: 'runtime_error', message: method }
      })
    },
    runtimeEnvironments: {
      call: async ({ selector, method }: { selector: string; method: string }) => {
        if (method === 'status.get') {
          return createCompatibleRuntimeStatusResponse(selector)
        }
        if (method === 'project.list') {
          listCalls += 1
          if (listCalls === 1) {
            return await new Promise((resolve) => {
              answerFirst = resolve
            })
          }
          return { ok: true, result: { projects: [project('shared', 'Studio payments')] } }
        }
        return { ok: false, error: { code: 'runtime_error', message: method } }
      }
    }
  })

  const { trigger } = mount(bot({ projectId: 'shared' }))
  await waitFor(() => expect(listCalls).toBe(1))

  // 流恢复：主机仍在线，但 generation 前进，之前发出的读取作废。
  act(() => noteBotHostCameBack(REMOTE_HOST))
  answerFirst?.({ ok: true, result: { projects: [project('shared', 'Stale payments')] } })

  await waitFor(() => expect(trigger().textContent).toContain('Studio payments'))
  expect(trigger().textContent).not.toContain('Stale payments')
  expect(trigger().hasAttribute('disabled')).toBe(false)
  expect(listCalls).toBeGreaterThanOrEqual(2)
})

it('saves a choice from the host catalog and resets secret grants', async () => {
  setLocalCatalog([project('shared', 'Local payments')])
  stubLocalRuntime([project('shared', 'Local payments')])
  stubRemoteHost('studio', [
    project('shared', 'Studio payments'),
    project('other', 'Studio website')
  ])

  const { trigger, update } = mount(
    bot({ projectId: 'shared', projectSecretGrants: ['STUDIO_DEPLOY_KEY'] })
  )
  await waitFor(() => expect(trigger().textContent).toContain('Studio payments'))

  fireEvent.click(trigger())
  fireEvent.click(await screen.findByRole('option', { name: 'Studio website' }))

  expect(update).toHaveBeenCalledWith({ projectId: 'other', projectSecretGrants: [] })
})

it('restarts the catalog read after stream recovery while the host stays live', async () => {
  setLocalCatalog([project('shared', 'Local payments')])
  stubLocalRuntime([project('shared', 'Local payments')])
  const replies: ((value: unknown) => void)[] = []
  vi.stubGlobal('api', {
    runtime: {
      call: async ({ method }: { method: string }) => ({
        ok: false,
        error: { code: 'runtime_error', message: method }
      })
    },
    runtimeEnvironments: {
      call: async ({ method }: { method: string }) => {
        if (method === 'status.get') {
          return createCompatibleRuntimeStatusResponse('studio')
        }
        if (method === 'project.list') {
          return new Promise((resolve) => replies.push(resolve))
        }
        return { ok: false, error: { code: 'runtime_error', message: method } }
      }
    }
  })

  const { trigger } = mount(bot({ projectId: 'shared' }))
  await waitFor(() => expect(replies.length).toBeGreaterThanOrEqual(1))

  // Stream recovery loses changes but keeps the host live: the read out from before is dropped
  // and a replacement read starts, so the catalog does not stay loading.
  act(() => noteBotHostCameBack(REMOTE_HOST))
  await waitFor(() => expect(replies.length).toBeGreaterThanOrEqual(2))

  const [stale, fresh] = replies
  act(() => {
    stale?.({ ok: true, result: { projects: [project('shared', 'Stale studio payments')] } })
    fresh?.({ ok: true, result: { projects: [project('shared', 'Studio payments')] } })
  })

  await waitFor(() => expect(trigger().textContent).toContain('Studio payments'))
  expect(trigger().textContent).not.toContain('Stale studio payments')
  expect(trigger().hasAttribute('disabled')).toBe(false)
})
