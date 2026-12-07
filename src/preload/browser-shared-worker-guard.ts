import type { ContextBridge } from 'electron'
import {
  installBrowserGuestSharedWorkerGuard,
  mayBeCrossOriginIsolatedContext
} from './browser/workers/browser-guest-shared-worker-guard'

// Registered on a session only after a guest noopener popup marks its StoragePartition is_guest=true.
const electron: {
  contextBridge: ContextBridge
} = require('electron')

if (mayBeCrossOriginIsolatedContext()) {
  electron.contextBridge.executeInMainWorld({
    func: installBrowserGuestSharedWorkerGuard
  })
}
