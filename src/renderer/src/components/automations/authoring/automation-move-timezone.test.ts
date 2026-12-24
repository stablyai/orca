import { afterEach, expect, it, vi } from 'vitest'
import { makeAutomation } from '../automations-page-fixtures'
import { buildAutomationHostCatalog } from '../hosts/automation-host-catalog'
import { resolveAutomationCreateDestination } from './automation-create-destination'
import { moveAutomationToDestination } from './automation-orca-save-operations'

const NOW = Date.parse('2026-06-01T12:00:00Z')

afterEach(() => {
  vi.unstubAllGlobals()
})

it('keeps a named time zone and start folder when an automation moves to another host', async () => {
  const source = makeAutomation({
    timezone: 'Asia/Tokyo',
    timezoneExplicit: true,
    rrule: '0 9 * * *',
    dtstart: NOW,
    startDir: 'packages/app'
  })
  let createParams: unknown
  const call = async (request: { method: string; params: unknown }) => {
    if (request.method === 'automation.create') {
      createParams = request.params
    }
    return { id: '1', ok: true, result: {} }
  }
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

  await moveAutomationToDestination(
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

  expect(createParams).toMatchObject({
    timezone: 'Asia/Tokyo',
    timezoneExplicit: true,
    startDir: 'packages/app'
  })
})
