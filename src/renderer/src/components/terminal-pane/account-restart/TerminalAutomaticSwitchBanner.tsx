import { useCallback, useSyncExternalStore } from 'react'
import { PaneTopWarningBanner } from '../appearance/pane-top-banner/PaneTopWarningBanner'

const noticesByPtyId = new Map<string, string>()
const listenersByPtyId = new Map<string, Set<() => void>>()
let ipcSubscribed = false

function setNotice(ptyId: string, text: string | null): void {
  const notify = (id: string) => listenersByPtyId.get(id)?.forEach((fn) => fn())
  if (text === null) {
    if (noticesByPtyId.delete(ptyId)) {
      notify(ptyId)
    }
  } else if (noticesByPtyId.get(ptyId) !== text) {
    noticesByPtyId.delete(ptyId)
    noticesByPtyId.set(ptyId, text)
    if (noticesByPtyId.size > 128) {
      const oldest = noticesByPtyId.keys().next().value!
      noticesByPtyId.delete(oldest)
      notify(oldest)
    }
    notify(ptyId)
  }
}

function subscribePtyNotice(ptyId: string, listener: () => void): () => void {
  if (!ipcSubscribed && typeof window !== 'undefined' && window.api?.pty?.onAutomaticSwitchNotice) {
    ipcSubscribed = true
    window.api.pty.onAutomaticSwitchNotice(({ ptyId: id, text }) => setNotice(id, text))
  }
  const set = listenersByPtyId.get(ptyId) ?? new Set()
  listenersByPtyId.set(ptyId, set)
  set.add(listener)
  return () => {
    set.delete(listener)
    if (set.size === 0) {
      listenersByPtyId.delete(ptyId)
    }
  }
}

/** Short in-pane note shown only when a limited terminal cannot switch or follow an account switch. */
export function TerminalAutomaticSwitchBanner({
  ptyId
}: {
  ptyId: string
}): React.JSX.Element | null {
  const subscribe = useCallback((l: () => void) => subscribePtyNotice(ptyId, l), [ptyId])
  const text = useSyncExternalStore(
    subscribe,
    () => noticesByPtyId.get(ptyId) ?? null,
    () => null
  )
  return text ? (
    <PaneTopWarningBanner
      tone="neutral"
      title={text}
      primaryAction={null}
      onDismiss={() => setNotice(ptyId, null)}
    />
  ) : null
}
