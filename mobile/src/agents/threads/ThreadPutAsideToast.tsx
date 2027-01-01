import { useCallback, useContext, useState } from 'react'
import { usePathname } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { TransientToast, useTransientToast } from '../../components/feedback/TransientToast'
import { MobileDictationPillContext } from '../../dictation/mobile-dictation-host-context'
import type { ThreadPutAsideNotice } from '../../mobile-web-shell/bridge/page-lifecycle/bridge-thread-put-aside'
import { useAppScreenFocused } from '../../navigation/use-app-screen-focus'
import { useHostClient } from '../../transport/connection/host-client-hooks'
import { useLatestThreadPutAside } from './put-aside-reach'
import { useShowPutAside } from './use-show-put-aside'
import { useThreadActions } from './use-thread-actions'
import { useThreadWrites } from './use-thread-writes'

// The screens under a session follow their computer's own notices.
const NOTHING_TO_READ = () => Promise.resolve()

/** Over a computer's screens: what was put away in the session just left, with its Undo. */
export function ThreadPutAsideToast() {
  const notice = useLatestThreadPutAside()
  const pathname = usePathname()
  // The session is still in front as the notice comes; the screen it goes back to shows it.
  const [came, setCame] = useState<{ expect: string; pathname: string } | null>(null)
  if (notice && came?.expect !== notice.expect) {
    setCame({ expect: notice.expect, pathname })
  }
  const { message, action, showActionToast } = useTransientToast()
  const [hostId, setHostId] = useState<string>()
  // Held on once the message has gone: an Undo pressed last may still be opening the tab again.
  const { client } = useHostClient(hostId, { passive: true })
  const clients = hostId && client ? [{ hostId, client }] : []
  const { change } = useThreadWrites(clients, NOTHING_TO_READ)
  const { showPutAside } = useThreadActions(clients, change, showActionToast)
  const show = useCallback(
    (put: ThreadPutAsideNotice) => {
      setHostId(put.hostId)
      showPutAside(put)
    },
    [showPutAside]
  )
  const from = notice?.from ?? came?.pathname
  const left = from !== pathname && pathname.startsWith('/h/')
  useShowPutAside(useAppScreenFocused() && left, show)
  const insets = useSafeAreaInsets()
  const clearance = useContext(MobileDictationPillContext)?.clearance ?? 0
  return (
    <TransientToast
      message={message}
      action={action}
      bottomInset={Math.max(insets.bottom, clearance)}
    />
  )
}
