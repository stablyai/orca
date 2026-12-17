import { useAppStore } from '@/store/index'
import { readRuntimeHostStatusEntry } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { installBrowserClientHostReclaim } from './restored-client-hosted-browser-host-attach'

/** The reclaim reads the app store only here, so the module the store's own slices import stays free of it. */
export function installAppBrowserClientHostReclaim(): () => void {
  return installBrowserClientHostReclaim({
    readState: () => useAppStore.getState(),
    isInContact: (environmentId) => Boolean(readRuntimeHostStatusEntry(environmentId)?.status)
  })
}
