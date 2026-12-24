const writers = new Map<string, Set<() => Promise<void>>>()
const suspended = new Set<string>()
// 同一编辑器存活期间持有共享租约。新挂载的窗口必须等迁移结束。
export function leaseThreadEditor(scope: string) {
  if (!scope.startsWith('agent-session:') || !navigator.locks) {
    return
  }
  let release: (() => void) | undefined
  let held = Promise.resolve()
  // 转独占前先等待浏览器确认本窗的共享锁已经释放。
  const acquire = () => {
    release?.()
    if (suspended.has(scope)) {
      return held
    }
    const done = Promise.withResolvers<void>()
    release = done.resolve
    held = navigator.locks.request(`orca-thread:${scope}`, { mode: 'shared' }, () => done.promise)
    return Promise.resolve()
  }
  const leases = writers.get(scope) ?? new Set()
  leases.add(acquire)
  writers.set(scope, leases)
  acquire()
  return () => {
    release?.()
    leases.delete(acquire)
    if (!leases.size) {
      writers.delete(scope)
    }
  }
}
// 暂停本窗租约，按稳定顺序一次取得两端独占权；其他编辑器仍在使用时立即拒绝。
export async function lockThreadEditors(
  from: string,
  to: string,
  run: () => Promise<void>,
  wait = false
) {
  const keys = [from, to].sort()
  if (keys.some((key) => suspended.has(key))) {
    throw new Error('thread_editor_busy')
  }
  const refresh = () =>
    Promise.all(keys.flatMap((key) => Array.from(writers.get(key) ?? [], (acquire) => acquire())))
  keys.forEach((key) => suspended.add(key))
  const enter = async (index: number): Promise<void> => {
    const key = keys[index]
    if (!key) {
      return run()
    }
    await navigator.locks.request(`orca-thread:${key}`, { ifAvailable: !wait }, async (lock) => {
      if (!lock) {
        throw new Error('thread_editor_busy')
      }
      await enter(index + 1)
    })
  }
  try {
    await refresh()
    await enter(0)
  } finally {
    keys.forEach((key) => suspended.delete(key))
    await refresh()
  }
}

const listeners = new Map<string, Set<() => void>>()
// 只在迁移释放后刷新目标页的资格，避开逐字输入的通知。
export function onThreadTransferFinished(sessionId: string, refresh: () => void) {
  const callbacks = listeners.get(sessionId) ?? new Set<() => void>()
  callbacks.add(refresh)
  listeners.set(sessionId, callbacks)
  return () => {
    callbacks.delete(refresh)
    if (!callbacks.size) {
      listeners.delete(sessionId)
    }
  }
}
// 迁移完成时目标可能早于宿主资格变更挂载。
export function threadTransferFinished(sessionId: string) {
  listeners.get(sessionId)?.forEach((refresh) => refresh())
}
