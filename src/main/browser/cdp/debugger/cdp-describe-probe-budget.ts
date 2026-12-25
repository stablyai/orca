import type { WebContents } from 'electron'

const MAX_NATIVE_DESCRIBE_PROBES = 8
const MAX_PENDING_DESCRIBE_WAITERS = 64
const DESCRIBE_NODE_TIMEOUT_MS = 2_000

type DescribeWaiter = {
  owner: symbol
  wake: () => void
}

type DescribeProbeBudget = {
  active: number
  stalled: number
  generation: number
  waiters: DescribeWaiter[]
  cleanupListeners: (() => void) | null
}

// Budget lives on the native WebContents debugger, not one proxy instance, because shared leases
// (e.g. screencast or display controller) keep Electron's pending_requests_ alive across proxy swaps.
const budgets = new WeakMap<WebContents, DescribeProbeBudget>()

function resetBudget(budget: DescribeProbeBudget): void {
  budget.generation += 1
  budget.active = 0
  budget.stalled = 0
  const cleanup = budget.cleanupListeners
  budget.cleanupListeners = null
  cleanup?.()
  while (budget.waiters.length > 0) {
    budget.waiters.shift()?.wake()
  }
}

function getBudget(webContents: WebContents): DescribeProbeBudget {
  let budget = budgets.get(webContents)
  if (!budget) {
    budget = { active: 0, stalled: 0, generation: 0, waiters: [], cleanupListeners: null }
    budgets.set(webContents, budget)
  }
  if (!webContents.isDestroyed() && webContents.debugger.isAttached() && !budget.cleanupListeners) {
    const onNativeDetach = (): void => resetBudget(budget)
    webContents.debugger.on('detach', onNativeDetach)
    const listenDestroyed = typeof webContents.on === 'function'
    if (listenDestroyed) {
      webContents.on('destroyed', onNativeDetach)
    }
    budget.cleanupListeners = () => {
      if (!webContents.isDestroyed()) {
        webContents.debugger.removeListener('detach', onNativeDetach)
        if (listenDestroyed) {
          webContents.removeListener('destroyed', onNativeDetach)
        }
      }
    }
  }
  return budget
}

/** Resets the native budget only if Electron's debugger is actually detached or destroyed. */
export function syncDescribeProbeBudgetAfterLeaseRelease(webContents: WebContents): void {
  const budget = budgets.get(webContents)
  if (!budget) {
    return
  }
  if (webContents.isDestroyed() || !webContents.debugger.isAttached()) {
    resetBudget(budget)
  }
}

/** Wakes and removes pending waiters belonging to one channel without clearing shared native debt. */
export function cancelOwnerDescribeProbeWaiters(webContents: WebContents, owner: symbol): void {
  const budget = budgets.get(webContents)
  if (!budget || budget.waiters.length === 0) {
    return
  }
  const kept: DescribeWaiter[] = []
  const toWake: DescribeWaiter[] = []
  for (const entry of budget.waiters) {
    if (entry.owner === owner) {
      toWake.push(entry)
    } else {
      kept.push(entry)
    }
  }
  budget.waiters = kept
  for (const entry of toWake) {
    entry.wake()
  }
}

function waitForSlot(budget: DescribeProbeBudget, owner: symbol, timeoutMs: number): Promise<void> {
  return new Promise<void>((resolve) => {
    let settled = false
    const entry: DescribeWaiter = {
      owner,
      wake: () => {
        if (settled) {
          return
        }
        settled = true
        clearTimeout(timer)
        resolve()
      }
    }
    const timer = setTimeout(() => {
      const index = budget.waiters.indexOf(entry)
      if (index !== -1) {
        budget.waiters.splice(index, 1)
      }
      entry.wake()
    }, timeoutMs)
    timer.unref?.()
    budget.waiters.push(entry)
  })
}

export async function runBoundedNativeDescribeNode(args: {
  webContents: WebContents
  owner: symbol
  isActive: () => boolean
  sendDescribe: () => Promise<unknown>
}): Promise<unknown> {
  const { webContents, owner, isActive, sendDescribe } = args
  if (!isActive() || webContents.isDestroyed()) {
    return null
  }
  const budget = getBudget(webContents)
  const deadline = Date.now() + DESCRIBE_NODE_TIMEOUT_MS
  while (budget.active >= MAX_NATIVE_DESCRIBE_PROBES) {
    if (!isActive()) {
      return null
    }
    if (budget.stalled > 0) {
      throw new Error('Describe probe budget exhausted by stalled native requests')
    }
    const remainingMs = deadline - Date.now()
    if (remainingMs <= 0) {
      throw new Error('DOM.describeNode timed out waiting for slot')
    }
    if (budget.waiters.length >= MAX_PENDING_DESCRIBE_WAITERS) {
      throw new Error('Describe probe queue saturated')
    }
    await waitForSlot(budget, owner, remainingMs)
    if (!isActive()) {
      if (budget.active < MAX_NATIVE_DESCRIBE_PROBES) {
        budget.waiters.shift()?.wake()
      }
      return null
    }
  }
  if (!isActive()) {
    return null
  }
  const generation = budget.generation
  budget.active += 1
  let timedOut = false
  const nativeProbe = sendDescribe()
  void nativeProbe
    .catch(() => undefined)
    .finally(() => {
      if (budget.generation !== generation) {
        return
      }
      budget.active = Math.max(0, budget.active - 1)
      if (timedOut) {
        budget.stalled = Math.max(0, budget.stalled - 1)
      }
      budget.waiters.shift()?.wake()
    })
  const remainingMs = Math.max(1, deadline - Date.now())
  let timeout: ReturnType<typeof setTimeout> | null = null
  try {
    return await Promise.race([
      nativeProbe,
      new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(() => {
          if (budget.generation === generation) {
            timedOut = true
            budget.stalled += 1
          }
          reject(new Error('DOM.describeNode timed out'))
        }, remainingMs)
        timeout.unref?.()
      })
    ])
  } finally {
    if (timeout !== null) {
      clearTimeout(timeout)
    }
  }
}
