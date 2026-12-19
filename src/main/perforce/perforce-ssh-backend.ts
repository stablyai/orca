import { localPerforceBackend, type PerforceBackend } from '../../shared/perforce/perforce-backend'
import { currentPerforceSettings } from '../../shared/perforce/p4-settings-context'
import { perforceSettingsForRemoteHost } from '../../shared/perforce/perforce-settings'
import { SshHostNotServedError } from '../providers/ssh-host-not-served-error'

/** What a remote host receives: the request's settings, without the ones that only make sense on this computer. */
export function remotePerforceSettings(): ReturnType<typeof perforceSettingsForRemoteHost> {
  return perforceSettingsForRemoteHost(currentPerforceSettings())
}

// Why: an SSH host's Orca server runs its Perforce over runtime RPC, as it runs Git; a request that
// reaches here names a host no server serves, so it refuses as Git does instead of running p4 locally.
function unservedRemotePerforceBackend(connectionId: string): PerforceBackend {
  const unavailable = (): Promise<never> => Promise.reject(new SshHostNotServedError(connectionId))
  return {
    detect: unavailable,
    status: unavailable,
    history: unavailable,
    diff: unavailable,
    open: unavailable,
    close: unavailable,
    edit: unavailable,
    discard: unavailable,
    submit: unavailable,
    sync: unavailable,
    shelve: unavailable,
    unshelve: unavailable,
    unshelveFrom: unavailable,
    deleteShelf: unavailable,
    shelveAndRevertFiles: unavailable,
    unshelveFiles: unavailable,
    createChangelist: unavailable,
    editDescription: unavailable,
    moveToChangelist: unavailable,
    deleteChangelist: unavailable,
    deleteChangelistWithFiles: unavailable,
    checkoutIfReadOnly: unavailable,
    isReadOnlyFile: unavailable,
    diffText: unavailable,
    info: unavailable
  }
}

/** Picks where p4 runs: this machine; an SSH folder is served by its host's Orca server instead. */
export function resolvePerforceBackend(connectionId?: string | null): PerforceBackend {
  return connectionId ? unservedRemotePerforceBackend(connectionId) : localPerforceBackend
}
