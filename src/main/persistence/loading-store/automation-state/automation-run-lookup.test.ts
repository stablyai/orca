import { expect, it, vi } from 'vitest'
import { AutomationService } from '../../../automations/automation-service'
import { cancelAutomationRun } from '../../../automations/run-history/automation-run-cancel'
import { toSshExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { hostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import { automation, loadRunStore, run, sshRunContext } from './automation-run-lookup.test-fixture'

it('keeps run ID lookups identical to the first stored match through history changes', async () => {
  const definition = automation('daily')
  const other = automation('other')
  const store = loadRunStore([definition, other], [run(1, definition.id, 'dispatched')])
  const runtime = store['runtime']
  const lookup = runtime.automationRunLookup
  vi.spyOn(store, 'flushPendingOrThrowAsync').mockResolvedValue(undefined)
  const service = new AutomationService(store)
  const expectParity = (...ids: string[]) => {
    for (const id of ids) {
      expect(store.getAutomationRun(id)).toBe(
        runtime.state.automationRuns.find((entry) => entry.id === id) ?? null
      )
    }
  }
  const expectCleared = () => {
    expect(lookup['indexedRuns']).toBeNull()
    expect(lookup['byId'].size).toBe(0)
  }

  expect(store.getAutomationRun('run-1')?.status).toBe('dispatched')
  expectParity('run-1', 'absent')
  const first = run(2, definition.id, 'dispatched')
  const duplicate = { ...first, title: 'Duplicate' }
  const sshRun = { ...run(3, other.id, 'completed'), runContext: sshRunContext() }
  runtime.state = { ...runtime.state, automationRuns: [first, duplicate, sshRun] }
  expect(store.getAutomationRun('run-1')).toBeNull()
  expect(store.getAutomationRun(first.id)).toBe(first)
  expectParity(first.id, sshRun.id, 'absent')

  const added = store.createAutomationRun(definition, 4, 'scheduled', undefined, 'new-run')
  expect(store.getAutomationRun(added.id)).toBe(added)
  store.createAutomationRun(definition, 5, 'scheduled', undefined, first.id)
  expect(store.getAutomationRun(first.id)).toBe(first)
  const updated = store.updateAutomationRun({ runId: first.id, status: 'dispatched' })
  expect(store.getAutomationRun(first.id)).toBe(updated)
  expectParity(first.id, added.id, sshRun.id)

  const cancel = () => cancelAutomationRun(service, definition.id, store.getAutomationRun(first.id))
  const cancelled = await cancel()
  expect(cancelled.status).toBe('dispatch_failed')
  expect(await cancel()).toBe(cancelled)
  expectParity(first.id, added.id, 'absent')

  store.updateAutomationRun({
    runId: added.id,
    status: 'skipped_unavailable',
    error: 'Host offline'
  })
  const folded = store.recordRepeatedAutomationSkip(definition.id, 'Host offline', 6)
  expect(folded?.occurrenceCount).toBe(2)
  expect(store.getAutomationRun(added.id)).toBe(folded)
  expectParity(added.id, first.id)

  const workspaceId = 'repo::/workspace'
  const oldHistory = Array.from({ length: 101 }, (_, index) => ({
    ...run(100 + index, definition.id, 'completed'),
    workspaceId
  }))
  runtime.state.automationRuns = [...oldHistory, sshRun]
  expectParity('run-100', 'run-200', sshRun.id)
  const retained = store.createAutomationRun(definition, 201, 'scheduled', undefined, 'retained')
  expectCleared()
  expect(store.getAutomationRun('run-100')).toBeNull()
  expectParity('run-200', retained.id, sshRun.id)

  expect(
    store.snapshotAutomationRunWorkspaceDisplayName(
      hostWorktreeTarget({ id: workspaceId, hostId: 'local' }),
      'New name'
    )
  ).toBe(100)
  expectCleared()
  expect(store.getAutomationRun('run-200')?.workspaceDisplayName).toBe('New name')
  expectParity('run-200', retained.id)

  store.deleteAutomation(definition.id)
  expectCleared()
  expect(store.getAutomationRun(retained.id)).toBeNull()
  expectParity('run-200', sshRun.id)

  store.reassignSshTargetId('old-target', 'new-target')
  expectCleared()
  expect(store.getAutomationRun(sshRun.id)?.runContext?.hostId).toBe(
    toSshExecutionHostId('new-target')
  )
  expectParity(sshRun.id, 'absent')
})
