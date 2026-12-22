import { afterEach, expect, it, vi } from 'vitest'
import { makeAutomation } from '../automations-page-fixtures'
import { buildAutomationHostCatalog } from '../hosts/automation-host-catalog'
import { resolveAutomationCreateDestination } from './automation-create-destination'
import { moveAutomationToDestination } from './automation-orca-save-operations'

const NOW = Date.parse('2026-06-01T12:00:00Z')

afterEach(() => {
  vi.unstubAllGlobals()
})

async function moveWithDestination(
  destinationAutomation: ReturnType<typeof makeAutomation>,
  inputSkipScheduleSpread: boolean
) {
  const source = makeAutomation({ skipScheduleSpread: inputSkipScheduleSpread })
  const methods: string[] = []
  const call = async (request: { method: string; params: unknown }) => {
    methods.push(request.method)
    return {
      id: '1',
      ok: true,
      result: request.method === 'automation.create' ? { automation: destinationAutomation } : {}
    }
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
  const result = await moveAutomationToDestination(
    {
      automationDispatchContext: { capturedOwners: new Map(), authority: { kind: 'desktop' } },
      editingRowKey: null,
      automationDialogTarget: { kind: 'local' },
      moveCreationKeysRef: { current: new Map() },
      invalidateWrittenHost: () => {}
    },
    source,
    target,
    {
      name,
      prompt,
      agentId,
      projectId,
      workspaceMode,
      timezone,
      rrule,
      dtstart,
      skipScheduleSpread: inputSkipScheduleSpread
    }
  )
  return { result, methods }
}

it('keeps the source when the acknowledged destination copy has the wrong spread timing', async () => {
  const { result, methods } = await moveWithDestination(
    makeAutomation({ id: 'copy-1', dtstart: NOW, skipScheduleSpread: false }),
    true
  )
  expect(result.originalRemoved).toBe(false)
  expect(result.saved.ok).toBe(false)
  if (!result.saved.ok) {
    expect(result.saved.notice.message).toContain('original was kept')
  }
  expect(methods).not.toContain('automation.delete')
})

it('keeps the source when the destination does not acknowledge the timing', async () => {
  const destination = makeAutomation({ id: 'copy-1', dtstart: NOW })
  delete destination.skipScheduleSpread
  const { result, methods } = await moveWithDestination(destination, false)
  expect(result.originalRemoved).toBe(false)
  expect(result.saved.ok).toBe(false)
  expect(methods).not.toContain('automation.delete')
})

it('retires the source when the destination copy carries the requested timing', async () => {
  const { result, methods } = await moveWithDestination(
    makeAutomation({ id: 'copy-1', dtstart: NOW, skipScheduleSpread: true }),
    true
  )
  expect(result.originalRemoved).toBe(true)
  expect(result.saved.ok).toBe(true)
  expect(methods).toContain('automation.delete')
})

it('retires the source when the destination acknowledges default spreading', async () => {
  const { result, methods } = await moveWithDestination(
    makeAutomation({ id: 'copy-1', dtstart: NOW, skipScheduleSpread: false }),
    false
  )
  expect(result.originalRemoved).toBe(true)
  expect(methods).toContain('automation.delete')
})
