// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { makeAutomation, makeAutomationListRow } from '../automations-page-fixtures'
import { buildAutomationHostCatalog } from '../hosts/automation-host-catalog'
import { useAutomationsPageLocalState } from '../use-automations-page-local-state'
import type { AutomationSaveContext } from './automation-save-context'
import { useAutomationEditorActions } from './use-automation-editor-actions'
import { useAutomationMigrateAction } from './use-automation-migrate-action'

vi.mock('../LazyAutomationsPageEditorDialog', () => ({ preloadAutomationsEditorDialog: () => {} }))

const save = vi.fn<(id: string | null) => Promise<void>>()
vi.mock('./automation-save-action', () => ({
  createAutomationSaveAction:
    ({ local }: AutomationSaveContext) =>
    () =>
      save(local.editingAutomationId)
}))
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))

afterEach(() => {
  vi.resetAllMocks()
  cleanup()
  vi.unstubAllGlobals()
})

function setup() {
  const ssh = {
    targetsHydrated: true,
    targets: [],
    removedTargetLabels: new Map(),
    connectionStatusByTargetId: new Map()
  }
  const { entries } = buildAutomationHostCatalog({
    desktop: {
      label: 'Desktop',
      ssh: { ...ssh, targets: [{ targetId: 'build', label: 'Build', generation: 1 }] }
    },
    runtimes: [
      {
        environmentId: 'server',
        label: 'Server',
        pairingRevision: 5,
        authorityHealth: 'fresh',
        querySupport: 'scoped',
        managedSshTargetId: 'build',
        ssh
      }
    ],
    runtimeCatalogSettled: true
  })
  const host = entries.find((entry) => entry.servedBy)!
  const automation = makeAutomation({
    executionTargetType: 'ssh',
    executionTargetId: 'build',
    executionTargetGeneration: 1,
    schedulerOwner: 'ssh_bridge',
    enabled: false
  })
  const row = makeAutomationListRow({ automation, catalogRef: host.stableRef })
  const other = makeAutomationListRow({
    automation: { ...automation, id: 'other' },
    catalogRef: host.stableRef
  })
  const projects = Promise.withResolvers<void>()
  const automations = [automation, other.automation]
  const items = automations.map(({ id }) => ({ automationId: id, selector: host.owner!.selector }))
  vi.stubGlobal('api', {
    runtime: { call: async () => ({ ok: true, result: { automations, items } }) }
  })
  const capturedOwners = new Map(
    [row, other].map(({ key }) => [key, { owner: host.owner, selector: host.owner!.selector }])
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Only the editor and migration share this partial page.
  const page = {
    store: { defaultAgent: 'claude', fetchRuntimeEnvironmentRepos: () => projects.promise },
    list: { hostCatalog: { entries } },
    destination: {
      rowRecoveryHost: () => host,
      automationDispatchContext: { capturedOwners, authority: { kind: 'desktop' } }
    },
    destinationForm: {
      editHostEntries: entries,
      editDestinationControl: {},
      destinationForProject: () => null,
      dialogRepos: [],
      dialogWorktrees: []
    }
  } as unknown as AutomationSaveContext
  const { result } = renderHook(() => {
    const local = useAutomationsPageLocalState(page.store)
    const context = { ...page, local }
    const editor = useAutomationEditorActions(context)
    return { local, editor, ...useAutomationMigrateAction(context, editor) }
  })
  return { result, projects, row, other }
}

it('keeps an edit started while Migrate is waiting for the server project list', async () => {
  const { result, projects, row } = setup()
  let pending!: Promise<void>
  act(() => {
    pending = result.current.migrateAutomation(row)
  })
  await act(async () => {
    await result.current.editor.openEditDialog(row)
  })
  act(() =>
    result.current.editor.handleDraftChange((draft) => ({ ...draft, prompt: 'Keep my edit' }))
  )
  await act(async () => {
    projects.resolve()
    await pending
  })

  expect(save).not.toHaveBeenCalled()
  expect(result.current.local.draft.prompt).toBe('Keep my edit')
  expect(result.current.local.createOpen).toBe(true)
  expect(result.current.migratingRowKey).toBeNull()
})

it('carries on when an editor was opened and closed while Migrate waited', async () => {
  const { result, projects, row, other } = setup()
  let pending!: Promise<void>
  act(() => {
    pending = result.current.migrateAutomation(row)
  })
  await act(async () => {
    await result.current.editor.openEditDialog(other)
  })
  act(() => result.current.local.setCreateOpen(false))
  await act(async () => {
    projects.resolve()
    await pending
  })

  expect(save).toHaveBeenCalledExactlyOnceWith(row.automation.id)
  expect(result.current.local.createOpen).toBe(false)
})
