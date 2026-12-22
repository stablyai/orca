// @vitest-environment happy-dom
// Perf contract: backend restart re-asks only refused panels in O(refused)
// reads with O(1) IPC listeners, and duplicate panels on the same root trigger one read, not N.
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { wslDistroStoppedMessage } from '../../../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import { useWslRefusalRecovery } from '@/components/right-sidebar/source-control/sync/use-refresh-on-host-contact'
import { createWslReadRefusals } from '@/components/right-sidebar/source-control/sync/wsl-status-refusals'

const STOPPED = wslDistroStoppedMessage('orca-qa-f4')
const runningListeners = new Set<(distro: string) => void>()
const readyListeners = new Set<(incarnation: string) => void>()

beforeEach(() => {
  runningListeners.clear()
  readyListeners.clear()
  vi.stubGlobal('api', {
    preflight: {
      onWslDistroRunning: (listener: (distro: string) => void) => {
        runningListeners.add(listener)
        return () => runningListeners.delete(listener)
      }
    },
    agentStatus: {
      onBackendReady: (listener: (incarnation: string) => void) => {
        readyListeners.add(listener)
        return () => readyListeners.delete(listener)
      }
    }
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  runningListeners.clear()
  readyListeners.clear()
})

it('re-reads only refused panels on restart at N=10 and N=100 with a single IPC listener', async () => {
  async function measure(totalPanels: number) {
    cleanup()
    const refusals = createWslReadRefusals()
    let refusedReads = 0
    let answeredReads = 0

    const panels = Array.from({ length: totalPanels }, (_, i) => ({
      id: `wt-${totalPanels}-${i}`,
      path: `\\\\wsl.localhost\\orca-qa-f4\\home\\qa\\repo-${i}`,
      refused: i % 5 < 2
    }))

    const hook = renderHook(() => {
      for (const panel of panels) {
        useWslRefusalRecovery(refusals, panel.id, () => {
          if (panel.refused) {
            refusedReads += 1
          } else {
            answeredReads += 1
          }
          void refusals
            .track(panel.id, panel.path, () => Promise.reject(new Error(STOPPED)))
            .catch(() => {})
        })
      }
    })

    for (const panel of panels) {
      await refusals
        .track(panel.id, panel.path, () =>
          panel.refused ? Promise.reject(new Error(STOPPED)) : Promise.resolve()
        )
        .catch(() => {})
    }

    const readyListenerCount = readyListeners.size
    const runningListenerCount = runningListeners.size
    readyListeners.forEach((listener) => listener(`inc-${totalPanels}`))
    await Promise.resolve()

    hook.unmount()
    return {
      reads: refusedReads + answeredReads,
      refusedReads,
      answeredReads,
      readyListenerCount,
      runningListenerCount
    }
  }

  expect(await measure(10)).toEqual({
    reads: 4,
    refusedReads: 4,
    answeredReads: 0,
    readyListenerCount: 1,
    runningListenerCount: 1
  })
  expect(await measure(100)).toEqual({
    reads: 40,
    refusedReads: 40,
    answeredReads: 0,
    readyListenerCount: 1,
    runningListenerCount: 1
  })
})

it('ten refused panels sharing one root trigger a single read on restart without replay churn', async () => {
  const refusals = createWslReadRefusals()
  const sharedPath = '\\\\wsl.localhost\\orca-qa-f4\\home\\qa\\shared'
  let reads = 0
  let settleRead: () => void = () => {}

  const hook = renderHook(() => {
    for (let i = 0; i < 10; i += 1) {
      useWslRefusalRecovery(refusals, 'wt-shared', () => {
        reads += 1
        void refusals
          .track(
            'wt-shared',
            sharedPath,
            () =>
              new Promise<void>((_resolve, reject) => {
                settleRead = () => reject(new Error(STOPPED))
              })
          )
          .catch(() => {})
      })
    }
  })

  await refusals
    .track('wt-shared', sharedPath, () => Promise.reject(new Error(STOPPED)))
    .catch(() => {})

  expect(readyListeners.size).toBe(1)
  readyListeners.forEach((listener) => listener('inc-2'))
  expect(reads).toBe(1)

  settleRead()
  await Promise.resolve()
  await Promise.resolve()
  expect(reads).toBe(1)

  hook.unmount()
  expect(readyListeners.size).toBe(0)
})
