import { expect, it } from 'vitest'
import { cancelPendingTrayClose, requestTrayClose } from './pending-tray-close'

function pendingClose() {
  const window = {}
  const actions: string[] = []
  let eligible = true
  let destroyed = false
  const probes: ((available: boolean) => void)[] = []
  const request = (): void => {
    requestTrayClose({
      window,
      probe: () => new Promise<boolean>((resolve) => probes.push(resolve)),
      isDestroyed: () => destroyed,
      isEligible: () => eligible,
      close: () => actions.push('close'),
      hide: () => actions.push('hide'),
      minimize: () => actions.push('minimize')
    })
  }
  const finish = async (index: number, available: boolean): Promise<void> => {
    probes[index](available)
    await Promise.resolve()
  }
  return {
    window,
    actions,
    probes,
    request,
    finish,
    disable: () => {
      eligible = false
    },
    destroy: () => {
      destroyed = true
    }
  }
}

it('completes the prevented close when eligibility changes during the probe', async () => {
  const attempt = pendingClose()
  attempt.request()
  attempt.disable()
  await attempt.finish(0, true)
  expect(attempt.actions).toEqual(['close'])
})

it('cancels a pending close on reopen and keeps a newer close independent', async () => {
  const attempt = pendingClose()
  attempt.request()
  cancelPendingTrayClose(attempt.window)
  attempt.request()
  await attempt.finish(0, true)
  expect(attempt.actions).toEqual([])
  attempt.request()
  expect(attempt.probes).toHaveLength(2)
  await attempt.finish(1, true)
  expect(attempt.actions).toEqual(['hide'])
})

it('leaves a reopened window alone after either probe result', async () => {
  for (const available of [true, false]) {
    const attempt = pendingClose()
    attempt.request()
    cancelPendingTrayClose(attempt.window)
    await attempt.finish(0, available)
    expect(attempt.actions).toEqual([])
  }
})

it('coalesces repeated closes and minimizes when the host is unavailable', async () => {
  const attempt = pendingClose()
  attempt.request()
  attempt.request()
  expect(attempt.probes).toHaveLength(1)
  await attempt.finish(0, false)
  expect(attempt.actions).toEqual(['minimize'])
})

it('discards a probe result after the window is destroyed', async () => {
  const attempt = pendingClose()
  attempt.request()
  attempt.destroy()
  await attempt.finish(0, true)
  expect(attempt.actions).toEqual([])
})
