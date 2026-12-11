import React from 'react'
import { useAppStore } from '@/store/index'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'

const CloudSshIncludeDialog = lazyWithRetry(() => import('./CloudSshIncludeDialog'))

/** The Orca Cloud SSH include confirmation, loaded only once the sidebar opens it. */
export function CloudSshIncludeDialogHost(): React.JSX.Element | null {
  const open = useAppStore((s) => s.activeModal === 'confirm-cloud-ssh-include')
  return open ? <CloudSshIncludeDialog /> : null
}
