import { expect, it, vi } from 'vitest'
import type { AutomationRun } from '../../../../shared/automations/history/automation-run'
import { toSshExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { AutomationService } from '../../../automations/automation-service'
import { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import { AUTOMATION_METHODS } from '../../../runtime/rpc/methods/automations/automations'
import { automation, loadRunStore, run, sshRunContext } from './automation-run-lookup.test-fixture'

it.each([10_000, 100_000])(
  'does no warm run-history reads for no-op cancels among %i runs',
  async (retained) => {
    const owner = automation('active')
    const pruningOwner = automation('pruning')
    const store = loadRunStore([owner, pruningOwner])
    const { state } = store['runtime']
    const oldestPrunable = retained - 101
    const history = Array.from({ length: retained }, (_, index) =>
      run(
        index,
        index < 4 ? owner.id : index >= oldestPrunable ? pruningOwner.id : `archive-${index}`,
        index < 4 ? 'dispatched' : 'completed'
      )
    )
    history[retained - 1].runContext = sshRunContext()
    let visits = 0
    const countReads = (runs: AutomationRun[]) =>
      new Proxy(runs, {
        get(target, key, receiver) {
          if (typeof key === 'string' && /^(0|[1-9]\d*)$/.test(key)) {
            visits++
          }
          // oxlint-disable-next-line anti-slop/no-reflect-get -- Preserve array methods and their proxy receiver.
          return Reflect.get(target, key, receiver)
        }
      })
    let runs = countReads(history)
    // Count reads on the replacement arrays too, so a rebuild after a real write is visible.
    Object.defineProperty(state, 'automationRuns', {
      get: () => runs,
      set: (next: AutomationRun[]) => {
        runs = countReads(next)
      }
    })
    const flush = vi.spyOn(store, 'flushPendingOrThrowAsync').mockResolvedValue(undefined)
    const runtime = new OrcaRuntimeService(store)
    runtime.setAutomationService(new AutomationService(store))
    const method = AUTOMATION_METHODS.find((entry) => entry.name === 'automation.cancelRun')!
    const cancel = async (runId: string, automationId = owner.id) =>
      (await method.handler({ runId, automationId }, { runtime })).run

    const finalId = `run-${retained - 1}`
    const finalRun = history[retained - 1]
    expect(store.getAutomationRun(finalId)).toBe(finalRun)
    expect(visits).toBe(retained)
    visits = 0
    for (let i = 0; i < 8; i++) {
      expect(store.getAutomationRun(finalId)).toBe(finalRun)
      expect(store.getAutomationRun('missing')).toBeNull()
      expect(await cancel(finalId, pruningOwner.id)).toBe(finalRun)
      await expect(cancel('missing')).rejects.toThrow('Automation run not found.')
    }
    expect(visits).toBe(0)
    expect(flush).not.toHaveBeenCalled()

    for (const index of [0, 1]) {
      const id = `run-${index}`
      const cancelled = await cancel(id)
      expect(cancelled.status).toBe('dispatch_failed')
      expect(store.getAutomationRun(id)).toBe(cancelled)
      expect(await cancel(id)).toBe(cancelled)
      // Cancel and its usage write each find the row, read it once, and map the existing history.
      expect(visits).toBe(2 * (retained + index + 2))
      visits = 0
    }

    flush.mockRejectedValueOnce(new Error('flush failed'))
    await expect(cancel('run-2')).rejects.toThrow('flush failed')
    expect(store.getAutomationRun('run-2')?.status).toBe('dispatch_failed')
    const retried = await cancel('run-2')
    expect(retried.status).toBe('dispatch_failed')
    expect(retried.usage?.status).toBe('unavailable')
    expect(store.getAutomationRun('run-2')).toBe(retried)

    const barrier = Promise.withResolvers<void>()
    const firstFlush = Promise.withResolvers<void>()
    const concurrentFlush = Promise.withResolvers<void>()
    flush
      .mockImplementationOnce(() => {
        firstFlush.resolve()
        return barrier.promise
      })
      .mockImplementationOnce(() => {
        concurrentFlush.resolve()
        return barrier.promise
      })
    const firstCancel = cancel('run-3')
    await firstFlush.promise
    let secondSettled = false
    const secondCancel = cancel('run-3').then((cancelled) => {
      secondSettled = true
      return cancelled
    })
    await concurrentFlush.promise
    expect(secondSettled).toBe(false)
    barrier.resolve()
    const cancelled = await Promise.all([firstCancel, secondCancel])
    expect(cancelled.map(({ status }) => status)).toEqual(['dispatch_failed', 'dispatch_failed'])
    expect(store.getAutomationRun('run-3')?.status).toBe('dispatch_failed')
    expect(await cancel('run-3')).toBe(store.getAutomationRun('run-3'))

    store.createAutomationRun(pruningOwner, retained, 'scheduled', undefined, 'new-run')
    visits = 0
    expect(store.getAutomationRun(`run-${oldestPrunable}`)).toBeNull()
    expect(store.getAutomationRun('new-run')?.status).toBe('pending')
    expect(visits).toBe(retained)

    const appended = store.createAutomationRun(pruningOwner, retained + 1, 'scheduled')
    visits = 0
    expect(store.getAutomationRun(appended.id)).toBe(appended)
    expect(visits).toBe(0)

    store.reassignSshTargetId('old-target', 'new-target')
    visits = 0
    const migrated = store.getAutomationRun(finalId)
    expect(migrated?.runContext?.hostId).toBe(toSshExecutionHostId('new-target'))
    expect(visits).toBe(retained + 1)
    expect(await cancel(finalId, pruningOwner.id)).toBe(migrated)
    expect(visits).toBe(retained + 1)
  }
)
