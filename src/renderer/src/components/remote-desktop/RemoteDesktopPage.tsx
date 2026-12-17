import { useEffect } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'
import { openRemoteDesktopWindow } from '../status-bar/host-connections/RemoteDesktopStatusAction'
import { RemoteDesktopRoot } from './RemoteDesktopRoot'

/** The remote desktop embedded in the main window's content area. */
export default function RemoteDesktopPage(): React.JSX.Element | null {
  const page = useAppStoreKey('remoteDesktopPage')
  const closePage = appStoreActions.closeRemoteDesktopPage

  useEffect(() => {
    if (!page) {
      closePage()
    }
  }, [closePage, page])

  if (!page) {
    return null
  }
  return (
    <RemoteDesktopRoot
      key={page.hostId}
      hostId={page.hostId}
      title={page.label}
      embedded
      onClose={closePage}
      onPopOut={() => {
        closePage()
        openRemoteDesktopWindow(page.hostId, page.label)
      }}
    />
  )
}
