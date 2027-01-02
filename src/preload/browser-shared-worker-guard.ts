import type { ContextBridge } from 'electron'
import { BROWSER_SHARED_WORKER_POISONED_CHANNEL } from '#shared/browser/guest-lifecycle/browser-guest-shared-worker-guard'
import { installBrowserGuestSharedWorkerGuard as guard } from './browser/workers/browser-guest-shared-worker-guard'

// Registered only after a guest noopener popup marks its StoragePartition is_guest=true.
if (process.contextIsolated) {
  const swKey = Symbol.for(BROWSER_SHARED_WORKER_POISONED_CHANNEL)
  Object.defineProperty(globalThis, swKey, { configurable: true, value: true })
  const { contextBridge }: { contextBridge: ContextBridge } = require('electron')
  contextBridge.executeInMainWorld({ func: guard, args: [() => true] })
}
