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
  inputSkipScheduleSpread: boolean,
  updateAppliesTiming = true,
  updateIgnoresPayload = false
) {
  const source = makeAutomation({ skipScheduleSpread: inputSkipScheduleSpread })
  const methods: string[] = []
  const call = async (request: { method: string; params: unknown }) => {
    methods.push(request.method)
    if (request.method === 'automation.create') {
      return { id: '1', ok: true, result: { automation: destinationAutomation } }
    }
    if (request.method === 'automation.update') {
      if (updateIgnoresPayload) {
        return { id: '1', ok: true, result: { automation: destinationAutomation } }
      }
      // Mirror the real merge: omitted fields keep the stored value.
      const params: unknown = request.params
      const rawUpdates: unknown =
        typeof params === 'object' && params !== null && 'updates' in params
          ? params.updates
          : undefined
      const definedUpdates: Record<string, unknown> =
        typeof rawUpdates === 'object' && rawUpdates !== null
          ? Object.fromEntries(
              Object.entries(rawUpdates).filter(([, value]) => value !== undefined)
            )
          : {}
      return {
        id: '1',
        ok: true,
        result: updateAppliesTiming
          ? {
              automation: {
                ...destinationAutomation,
                ...definedUpdates,
                skipScheduleSpread:
                  definedUpdates.skipScheduleSpread ??
                  destinationAutomation.skipScheduleSpread ??
                  false
              }
            }
          : {}
      }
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

it('reconciles an idempotent destination copy to the requested timing and completes the move', async () => {
  const { result, methods } = await moveWithDestination(
    makeAutomation({ id: 'copy-1', dtstart: NOW, skipScheduleSpread: false }),
    true
  )
  expect(result.originalRemoved).toBe(true)
  expect(result.saved.ok).toBe(true)
  expect(methods).toContain('automation.update')
  expect(methods).toContain('automation.delete')
})

it('reconciles an opted-out destination copy back to default spreading and completes the move', async () => {
  const { result, methods } = await moveWithDestination(
    makeAutomation({ id: 'copy-1', dtstart: NOW, skipScheduleSpread: true }),
    false
  )
  expect(result.originalRemoved).toBe(true)
  expect(result.saved.ok).toBe(true)
  expect(methods).toContain('automation.update')
  expect(methods).toContain('automation.delete')
})

it('keeps the source when the destination copy cannot take the requested timing', async () => {
  const { result, methods } = await moveWithDestination(
    makeAutomation({ id: 'copy-1', dtstart: NOW, skipScheduleSpread: false }),
    true,
    false
  )
  expect(result.originalRemoved).toBe(false)
  expect(result.saved.ok).toBe(false)
  if (!result.saved.ok) {
    expect(result.saved.notice.message).toContain('original was kept')
  }
  expect(methods).not.toContain('automation.delete')
})

it('keeps the source when the destination does not acknowledge a requested opt-out', async () => {
  const destination = makeAutomation({ id: 'copy-1', dtstart: NOW })
  delete destination.skipScheduleSpread
  const { result, methods } = await moveWithDestination(destination, true, false)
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

it('reconciles an idempotent destination copy that carries earlier content and completes the move', async () => {
  const { result, methods } = await moveWithDestination(
    makeAutomation({
      id: 'copy-1',
      dtstart: NOW,
      prompt: 'Earlier prompt',
      skipScheduleSpread: true
    }),
    true
  )
  expect(result.originalRemoved).toBe(true)
  expect(result.saved.ok).toBe(true)
  if (result.saved.ok) {
    expect(result.saved.value.prompt).toBe('Run the nightly sweep')
  }
  expect(methods).toContain('automation.update')
  expect(methods).toContain('automation.delete')
})

it('keeps the source when the destination copy cannot take the requested content', async () => {
  const { result, methods } = await moveWithDestination(
    makeAutomation({
      id: 'copy-1',
      dtstart: NOW,
      prompt: 'Earlier prompt',
      skipScheduleSpread: true
    }),
    true,
    true,
    true
  )
  expect(result.originalRemoved).toBe(false)
  expect(result.saved.ok).toBe(false)
  expect(methods).not.toContain('automation.delete')
})

it('retires the source when an older destination omits the timing field for default spreading', async () => {
  const destination = makeAutomation({ id: 'copy-1', dtstart: NOW })
  delete destination.skipScheduleSpread
  const { result, methods } = await moveWithDestination(destination, false)
  expect(result.originalRemoved).toBe(true)
  expect(result.saved.ok).toBe(true)
  expect(methods).not.toContain('automation.update')
  expect(methods).toContain('automation.delete')
})
