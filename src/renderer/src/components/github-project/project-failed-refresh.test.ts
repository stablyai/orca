// @vitest-environment happy-dom
// A refresh that fails must never take away what someone is typing into a project cell.
import { createElement } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { registerWorkspaceHttpLinkBrowserOpener } from '@/lib/browser/navigation/http-link-routing'
import { useAppStore } from '@/store/index'
import type { GhAuthDiagnostic } from '#shared/github/accounts/auth-types'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import { projectRelationsTableFixture } from '#shared/github/projects/project-relations.test-fixture'
import type {
  GetProjectViewTableResult,
  GitHubProjectViewError
} from '#shared/github/projects/project-result-types'
import { buildRemediation } from './auth-errors/GhAuthErrorHelp'
import ProjectViewWrapper from './ProjectViewWrapper'

const project = { owner: 'acme', ownerType: 'organization' as const, number: 7 }
const diagnostic: GhAuthDiagnostic = {
  ghAvailable: true,
  activeAccount: null,
  accounts: [],
  envTokenInProcess: null,
  missingScopes: [],
  requiredScopes: ['project', 'read:org', 'repo'],
  hasKeyringFallback: false,
  requiredHost: null,
  requiredHostAuthenticated: null
}
const initialState = useAppStore.getState()
const selectedRepoIds = new Set<string>()
let stored = { note: 'old note', due: '2027-01-05' }
let failure: GitHubProjectViewError | null = null
const copied: string[] = []
const save = vi.fn(async () => ({ ok: false as const, error: failure! }))

function loadedTable({ note, due } = stored): Extract<
  GetProjectViewTableResult,
  { ok: true }
>['data'] {
  const table = projectRelationsTableFixture()
  const fields = [
    { kind: 'field' as const, id: 'title', name: 'Title', dataType: 'TITLE' },
    { kind: 'field' as const, id: 'note', name: 'Notes', dataType: 'TEXT' },
    { kind: 'field' as const, id: 'points', name: 'Points', dataType: 'NUMBER' },
    { kind: 'field' as const, id: 'due', name: 'Due', dataType: 'DATE' }
  ]
  return {
    ...table,
    project: { ...table.project, ...project, host: 'github.com' },
    selectedView: { ...table.selectedView, id: 'view', fields },
    rows: [
      {
        ...table.rows[0],
        itemType: 'DRAFT_ISSUE',
        fieldValuesByFieldId: {
          note: { kind: 'text', fieldId: 'note', text: note },
          points: { kind: 'number', fieldId: 'points', number: 3 },
          due: { kind: 'date', fieldId: 'due', date: due }
        }
      }
    ],
    totalCount: 1
  }
}

beforeEach(() => {
  failure = null
  stored = { note: 'old note', due: '2027-01-05' }
  copied.length = 0
  save.mockClear()
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: {
      gh: {
        getProjectViewTable: async (): Promise<GetProjectViewTableResult> =>
          failure ? { ok: false, error: { ...failure } } : { ok: true, data: loadedTable() },
        listProjectViews: async () => ({ ok: true, views: [] }),
        updateProjectItemField: save,
        clearProjectItemField: save,
        // Signed out of github.com with Enterprise as gh's default: no host means the Enterprise answer.
        diagnoseAuth: async (args?: { host?: string }): Promise<GhAuthDiagnostic> =>
          args?.host
            ? { ...diagnostic, requiredHost: args.host, requiredHostAuthenticated: false }
            : { ...diagnostic, envTokenInProcess: 'GH_ENTERPRISE_TOKEN' }
      },
      ui: { writeClipboardText: async (text: string) => void copied.push(text) }
    }
  })
  const key = 'organization:acme:7'
  useAppStore.setState({
    ...initialState,
    repos: [],
    settings: {
      ...getDefaultSettings('/home/me'),
      githubProjects: {
        pinned: [],
        recent: [],
        lastViewByProject: { [key]: { viewId: 'view' } },
        activeProject: { ...project, host: 'github.com' }
      }
    }
  })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  useAppStore.setState(initialState, true)
  Reflect.deleteProperty(window, 'api')
})

async function openProject(sourceHostId: ExecutionHostId = LOCAL_EXECUTION_HOST_ID): Promise<void> {
  render(
    createElement(
      TooltipProvider,
      null,
      createElement(ProjectViewWrapper, { selectedRepoIds, sourceHostId })
    )
  )
  await screen.findByRole('button', { name: 'Refresh' })
  await screen.findByLabelText('Due')
}

async function typeInCell(shown: string, label: string, draft: string): Promise<HTMLInputElement> {
  const closed = screen.queryByRole('button', { name: shown })
  if (closed) {
    fireEvent.click(closed)
  }
  const input = screen.getByLabelText<HTMLInputElement>(label)
  await act(async () => input.focus())
  fireEvent.change(input, { target: { value: draft } })
  return input
}

// A browser moves focus on mouse down unless the page prevents it.
async function pressWithMouse(name: string): Promise<void> {
  const button = screen.getByRole('button', { name })
  await act(async () => {
    if (fireEvent.mouseDown(button)) {
      button.focus()
    }
    fireEvent.mouseUp(button)
    fireEvent.click(button)
  })
}

it.each([
  ['text', 'old note', 'Notes', 'half-typed note'],
  ['number', '3', 'Points', '42'],
  ['date', '2027-01-05', 'Due', '2027-02-09']
])('keeps a half-typed %s cell when a refresh fails', async (_kind, shown, label, draft) => {
  await openProject()
  const input = await typeInCell(shown, label, draft)
  failure = { type: 'network_error', message: 'offline' }

  await pressWithMouse('Refresh')
  await screen.findByText("Couldn't refresh from GitHub.")
  expect(screen.getByLabelText(label)).toBe(input)
  expect(input.value).toBe(draft)

  vi.spyOn(document, 'hasFocus').mockReturnValue(false)
  fireEvent.blur(input)
  fireEvent.blur(window)
  await pressWithMouse('Retry')
  await screen.findByText("Couldn't refresh from GitHub.")
  expect(screen.getByLabelText(label)).toBe(input)
  expect(input.value).toBe(draft)
  expect(save).not.toHaveBeenCalled()
})

it('keeps a typed date when a refresh brings a different one', async () => {
  await openProject()
  const input = await typeInCell('2027-01-05', 'Due', '2027-02-09')
  stored = { note: 'new note', due: '2027-03-03' }
  await pressWithMouse('Refresh')

  await screen.findByRole('button', { name: 'new note' })
  expect(screen.getByLabelText('Due')).toBe(input)
  expect(document.activeElement).toBe(input)
  expect(input.value).toBe('2027-02-09')
  expect(save).not.toHaveBeenCalled()
})

it('leaving an untouched text cell keeps what a refresh brought', async () => {
  await openProject()
  fireEvent.click(screen.getByRole('button', { name: 'old note' }))
  const input = screen.getByLabelText<HTMLInputElement>('Notes')
  await act(async () => input.focus())
  stored = { note: 'new note', due: '2027-03-03' }
  await pressWithMouse('Refresh')
  await waitFor(() =>
    expect(screen.getByLabelText<HTMLInputElement>('Due').value).toBe('2027-03-03')
  )
  await act(async () => input.blur())

  await screen.findByRole('button', { name: 'new note' })
  expect(save).not.toHaveBeenCalled()
})

it('keeps a half-typed cell while copying the login command and retrying signed out', async () => {
  await openProject()
  const input = await typeInCell('old note', 'Notes', 'half-typed note')
  failure = { type: 'auth_required', message: 'signed out' }
  await pressWithMouse('Refresh')

  await screen.findByText('You’re not signed in to GitHub via `gh`.')
  await pressWithMouse('Copy login command')
  expect(copied).toEqual(['gh auth login'])
  await pressWithMouse('Retry')
  await screen.findByText('You’re not signed in to GitHub via `gh`.')

  expect(document.activeElement).toBe(input)
  expect(input.value).toBe('half-typed note')
  expect(save).not.toHaveBeenCalled()
})

it('opens Docs outside Orca so a half-typed cell stays open', async () => {
  const openedInOrca: string[] = []
  const openedOutside: string[] = []
  registerWorkspaceHttpLinkBrowserOpener(async ({ url }) => void openedInOrca.push(url))
  onTestFinished(() => registerWorkspaceHttpLinkBrowserOpener(null))
  Object.assign(window.api, {
    shell: { openUrl: async (url: string) => void openedOutside.push(url) }
  })
  window.api.gh.diagnoseAuth = async () => ({ ...diagnostic, ghAvailable: false })
  useAppStore.setState((state) => ({
    activeWorktreeId: FLOATING_TERMINAL_WORKTREE_ID,
    settings: { ...state.settings!, openLinksInApp: true }
  }))
  await openProject()
  const input = await typeInCell('old note', 'Notes', 'half-typed note')
  failure = { type: 'auth_required', message: 'gh missing' }
  await pressWithMouse('Refresh')

  await screen.findByRole('button', { name: 'Docs' })
  await pressWithMouse('Docs')

  expect(openedInOrca).toEqual([])
  expect(openedOutside).toEqual(['https://cli.github.com/'])
  expect(screen.getByLabelText('Notes')).toBe(input)
  expect(input.value).toBe('half-typed note')
  expect(save).not.toHaveBeenCalled()
})

it('diagnoses github.com for a saved project that names no host', async () => {
  useAppStore.setState(({ settings }) => ({
    settings: {
      ...settings!,
      githubProjects: { ...settings!.githubProjects!, activeProject: project }
    }
  }))
  await openProject()
  failure = { type: 'auth_required', message: 'signed out' }
  await pressWithMouse('Refresh')

  await screen.findByText('You’re not signed in to GitHub via `gh`.')
  await pressWithMouse('Copy login command')
  expect(copied).toEqual(['gh auth login'])
})

it.each(['the web client', 'a server'])(
  'shows the read error when `gh` cannot be checked from %s',
  async (reader) => {
    const server = 'server-1'
    const { gh } = window.api
    Object.assign(window.api, {
      runtimeEnvironments: {
        call: async ({ method }: { method: string }) =>
          method === 'status.get'
            ? createCompatibleRuntimeStatusResponse(server)
            : {
                ok: true,
                id: method,
                result:
                  method === 'github.project.viewTable'
                    ? await gh.getProjectViewTable({
                        owner: project.owner,
                        ownerType: project.ownerType,
                        projectNumber: project.number
                      })
                    : { ok: true, views: [] },
                _meta: { runtimeId: server }
              }
      }
    })
    Object.assign(gh, {
      diagnoseAuth: async () =>
        reader === 'a server'
          ? { ...diagnostic, ghAvailable: false }
          : { ok: false, message: 'Unavailable in the web client.' }
    })
    await openProject(
      reader === 'a server' ? toRuntimeExecutionHostId(server) : LOCAL_EXECUTION_HOST_ID
    )
    failure = { type: 'auth_required', message: 'signed out' }
    await pressWithMouse('Refresh')

    const notice = await screen.findByText("Couldn't refresh from GitHub.")
    expect(notice.title).toBe(
      'Sign in to GitHub to load project tasks. Run `gh auth login --hostname github.com`.'
    )
    // Let a wrong diagnosis land before checking that none did.
    await act(async () => {})
    expect(screen.queryByRole('button', { name: 'Docs' })).toBeNull()
  }
)

it('offers the fix for the cause that applies first', () => {
  const account = {
    host: 'github.com',
    user: 'mira',
    active: true,
    envToken: null,
    source: 'keyring' as const,
    scopes: []
  }
  const missing = { activeAccount: account, missingScopes: ['project'] }
  const actionFor = (diag: Partial<GhAuthDiagnostic> | null) =>
    buildRemediation('reason', 'scope_missing', diag && { ...diagnostic, ...diag }).line?.action

  expect(actionFor(null)).toBeUndefined()
  expect(
    actionFor({
      ...missing,
      ghAvailable: false,
      requiredHost: 'ghe.acme.test',
      requiredHostAuthenticated: false
    })
  ).toMatchObject({ command: 'gh auth login --hostname ghe.acme.test' })
  expect(actionFor({ ...missing, ghAvailable: false })).toEqual({
    docsUrl: 'https://cli.github.com/'
  })
  expect(
    actionFor({ ...missing, activeAccount: { ...account, envToken: 'GH_TOKEN' } })
  ).toMatchObject({ command: expect.stringContaining('GH_TOKEN') })
  expect(actionFor({ ...missing, envTokenInProcess: 'GITHUB_TOKEN' })).toMatchObject({
    command: expect.stringContaining('GITHUB_TOKEN')
  })
  expect(actionFor({ missingScopes: ['project'] })).toMatchObject({ command: 'gh auth login' })
  expect(actionFor(missing)).toMatchObject({
    command: 'gh auth refresh -s project -s read:org -s repo'
  })
  expect(actionFor({ activeAccount: account })).toMatchObject({
    docsUrl: expect.stringContaining('docs.github.com')
  })
})
