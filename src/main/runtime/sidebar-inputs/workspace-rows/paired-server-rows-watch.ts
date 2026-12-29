import type {
  MobileDesktopRelayHosts,
  MobileDesktopRelayHostWatch
} from '../../mobile-desktop-relay/mobile-desktop-relay-hosts'
import type { ServerEntry } from './paired-server-rows-state'
export function watchPairedServerRows(
  hosts: MobileDesktopRelayHosts,
  entry: ServerEntry,
  owner: {
    attachment: () => object | null
    current: (entry: ServerEntry) => boolean
    refresh: (environmentId: string) => Promise<unknown>
    /** A watch that heard its ready closed, so changes since may have gone unheard. */
    lost: (entry: ServerEntry) => void
  }
): void {
  const attachment = owner.attachment()
  const setup = {}
  const contactGeneration = entry.contactGeneration
  entry.watchSetup = setup
  let closed = false
  let heard = false
  let installed: MobileDesktopRelayHostWatch | null = null
  const current = (): boolean =>
    owner.attachment() === attachment &&
    owner.current(entry) &&
    entry.watchSetup === setup &&
    entry.inContact
  void Promise.resolve()
    .then(() => {
      if (!current()) {
        return null
      }
      return hosts.watchChanges({ environmentId: entry.environmentId }, entry.identity, {
        onChange: ({ catalog }) => {
          if (current()) {
            heard = true
            entry.refreshAgain ||= entry.refreshing !== null
            entry.catalogStale ||= catalog
            void owner.refresh(entry.environmentId)
          }
        },
        onClose: () => {
          closed = true
          if (current() && entry.watch === installed) {
            entry.watch = null
            entry.watchSetup = null
            if (heard) {
              owner.lost(entry)
            }
          }
        }
      })
    })
    .then((watch) => {
      if (!watch) {
        return
      }
      if (
        !current() ||
        closed ||
        contactGeneration !== entry.contactGeneration ||
        !watch.current()
      ) {
        watch.close()
        if (entry.watchSetup === setup) {
          entry.watchSetup = null
        }
        return
      }
      installed = watch
      entry.watch = watch
    })
    .catch((error: unknown) => {
      if (entry.watchSetup === setup) {
        entry.watchSetup = null
      }
      console.warn('[paired-server-rows] could not watch server', error)
    })
}
