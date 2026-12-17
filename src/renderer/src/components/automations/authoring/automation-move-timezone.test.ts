import { afterEach, expect, it, vi } from 'vitest'
import {
  assertAutomationDefinitionVersion,
  type AutomationDefinitionVersion
} from '../../../../../shared/automations/ownership/automation-owner-precondition'
import { makeAutomation } from '../automations-page-fixtures'
import { buildAutomationHostCatalog } from '../hosts/automation-host-catalog'
import { resolveAutomationCreateDestination } from './automation-create-destination'
import { moveAutomationToDestination } from './automation-orca-save-operations'

const NOW = Date.parse('2026-06-01T12:00:00Z')
const SAVED_FOLDER = 'packages/app'

afterEach(() => {
  vi.unstubAllGlobals()
})

type MoveRequest = {
  method: string
  params?: {
    action?: 'verify' | 'delete' | 'enable'
    id?: string
    expectedDefinition?: AutomationDefinitionVersion
  }
}

function moveFixture(options: { dropFolder?: boolean; editSourceDuringMove?: boolean } = {}) {
  const source = makeAutomation({
    id: 'source',
    updatedAt: NOW,
    enabled: true,
    startDir: SAVED_FOLDER,
    timezone: 'Asia/Tokyo',
    timezoneExplicit: true,
    rrule: '0 9 * * *',
    dtstart: NOW
  })
  const staged = {
    ...source,
    id: 'replacement',
    enabled: false,
    startDir: options.dropFolder ? null : source.startDir
  }
  let storedSource = source
  const call = vi.fn(async ({ method, params = {} }: MoveRequest) => {
    try {
      if (method === 'automation.create') {
        return { id: '1', ok: true, result: { automation: staged } }
      }
      if (method === 'automation.list') {
        return { id: '1', ok: true, result: { automations: [storedSource] } }
      }
      if (params.action === 'verify') {
        if (options.editSourceDuringMove) {
          storedSource = { ...source, startDir: 'packages/concurrent-edit' }
        }
        return { id: '1', ok: true, result: { automation: staged } }
      }
      if (params.action === 'delete') {
        assertAutomationDefinitionVersion(
          params.id === source.id ? storedSource : staged,
          params.expectedDefinition
        )
        return { id: '1', ok: true, result: { removed: true, id: params.id } }
      }
      if (params.action === 'enable') {
        return { id: '1', ok: true, result: { automation: { ...staged, enabled: true } } }
      }
      throw new Error('Unexpected automation call')
    } catch (error) {
      return {
        id: '1',
        ok: false,
        error: {
          code: 'invalid_argument',
          message: error instanceof Error ? error.message : String(error)
        }
      }
    }
  })
  vi.stubGlobal('window', { api: { runtime: { call } } })
  const { entries } = buildAutomationHostCatalog({
    desktop: {
      label: 'This computer',
      ssh: {
        targetsHydrated: true,
        targets: [],
        removedTargetLabels: new Map(),
        connectionStatusByTargetId: new Map()
      }
    },
    runtimes: [],
    runtimeCatalogSettled: true
  })
  const target = resolveAutomationCreateDestination(entries[0])
  if (target.status !== 'ready') {
    throw new Error('The desktop cannot hold automations.')
  }
  const { name, prompt, agentId, projectId, workspaceMode, timezone, rrule, dtstart } = source
  const move = () =>
    moveAutomationToDestination(
      {
        automationDispatchContext: { capturedOwners: new Map(), authority: { kind: 'desktop' } },
        editingRowKey: null,
        automationDialogTarget: { kind: 'local' },
        moveCreationKeysRef: { current: new Map() },
        invalidateWrittenHost: () => {}
      },
      source,
      target,
      { name, prompt, agentId, projectId, workspaceMode, timezone, rrule, dtstart }
    )
  return { call, move }
}

it('keeps the saved folder and named time zone and enables only after the verified source is removed', async () => {
  const { call, move } = moveFixture()
  await expect(move()).resolves.toMatchObject({
    originalRemoved: true,
    saved: { ok: true, value: { enabled: true, startDir: SAVED_FOLDER } }
  })
  expect(call).toHaveBeenNthCalledWith(
    1,
    expect.objectContaining({
      method: 'automation.create',
      params: expect.objectContaining({
        timezone: 'Asia/Tokyo',
        timezoneExplicit: true,
        startDir: SAVED_FOLDER,
        enabled: false
      })
    })
  )
  expect(
    call.mock.calls.map(([request]) => [request.method, request.params?.action, request.params?.id])
  ).toEqual([
    ['automation.create', undefined, undefined],
    ['automation.commitMove', 'verify', 'replacement'],
    ['automation.commitMove', 'delete', 'source'],
    ['automation.commitMove', 'enable', 'replacement']
  ])
})

it('keeps the original and cleans up the paused copy if its saved folder is missing', async () => {
  const { call, move } = moveFixture({ dropFolder: true })
  await expect(move()).resolves.toMatchObject({ originalRemoved: false, saved: { ok: false } })
  expect(call.mock.calls.map(([{ params }]) => [params?.action, params?.id])).toEqual([
    [undefined, undefined],
    ['delete', 'replacement']
  ])
})

it('keeps a folder changed by another editor even when the timestamp is unchanged', async () => {
  const { call, move } = moveFixture({ editSourceDuringMove: true })
  await expect(move()).resolves.toMatchObject({ originalRemoved: false, saved: { ok: false } })
  expect(
    call.mock.calls.map(([request]) => [request.method, request.params?.action, request.params?.id])
  ).toEqual([
    ['automation.create', undefined, undefined],
    ['automation.commitMove', 'verify', 'replacement'],
    ['automation.commitMove', 'delete', 'source'],
    ['automation.list', undefined, undefined],
    ['automation.commitMove', 'delete', 'replacement']
  ])
})
