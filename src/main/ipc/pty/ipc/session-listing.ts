import type { ResourceViewAdmission } from '../../../../shared/diagnostics/resource-view-admission'
import type {
  PtyListedSession,
  PtySessionListScope
} from '../../../../shared/terminal/pty/lifecycle/pty-listed-session'
import { assertResourceViewVisible } from '../../../window/visibility/resource-view-admission'
import { getPtyIpc } from '../pty-host-bindings'
import type { ResolvedPtyHost } from '../provider/registry'

export function installPtySessionListingIpcHandler(deps: {
  getLocalPtyProviderStartupPromise: (hostId?: ResolvedPtyHost) => Promise<void> | undefined
  /** The runtime's record of a terminal, which files a teammate's own under their person key. */
  ptyRecordOf?: (ptyId: string) => { worktreeId: string } | undefined
}): void {
  const ipcMain = getPtyIpc()
  const { getLocalPtyProviderStartupPromise } = deps
  const ownerView = { ptyRecordOf: deps.ptyRecordOf ?? (() => undefined) }

  ipcMain.handle(
    'pty:listSessions',
    async (
      event,
      scope?: PtySessionListScope,
      viewAdmission?: ResourceViewAdmission
    ): Promise<PtyListedSession[]> => {
      assertResourceViewVisible(event, viewAdmission)
      if (scope !== undefined) {
        if (
          !scope ||
          (scope.includeUnrouted !== undefined && typeof scope.includeUnrouted !== 'boolean') ||
          (scope.includeUnrouted === true &&
            (scope.connectionId !== null || viewAdmission?.resourceManagerView !== true)) ||
          (scope.connectionId !== null &&
            (typeof scope.connectionId !== 'string' || !scope.connectionId.trim()))
        ) {
          throw new Error('invalid_pty_session_list_scope')
        }
        // Select the daemon only after startup has handed off ownership.
        if (scope.connectionId === null) {
          await getLocalPtyProviderStartupPromise()
        }
      }
      const { listPtySessions } = await import('./session-inventory')
      return listPtySessions(event, ownerView, scope, viewAdmission)
    }
  )
}
