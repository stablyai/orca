import type { IpcMainInvokeEvent } from 'electron'
import type { ResourceViewAdmission } from '../../../../shared/diagnostics/resource-view-admission'
import { assertResourceViewVisible } from '../../../window/visibility/resource-view-admission'
import { getPtyHostBindings } from '../pty-host-bindings'
import { resolvePtyHolderWindow } from '../delivery/pty-window-holder-bridge'
import {
  PtyProcessListAdmission,
  visitPtyProcessListingsInBatches
} from '../../../providers/pty/process-list-admission'
import {
  ptySessionIdentity,
  type PtyListedSession,
  type PtySessionListScope
} from '../../../../shared/terminal/pty/lifecycle/pty-listed-session'
import { isTeammatePty } from '../../../runtime/terminal/records/pty-audience'
import { ptyOwnership } from '../provider/ownership-state'
import { getProvider, registeredPtyProviders } from '../provider/registry'
import {
  getConnectionExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../shared/execution-host/execution-host'

export async function listPtySessions(
  event: IpcMainInvokeEvent,
  ownerView: { ptyRecordOf: (ptyId: string) => { worktreeId: string } | undefined },
  scope?: PtySessionListScope,
  viewAdmission?: ResourceViewAdmission
): Promise<PtyListedSession[]> {
  assertResourceViewVisible(event, viewAdmission)
  const deduped = new Map<string, PtyListedSession>()
  const admission = new PtyProcessListAdmission()
  const diagnostic = scope?.includeUnrouted === true
  // Only a full window can hold PTYs, so only it learns which ones another window holds.
  const fullWindowSender = Boolean(
    getPtyHostBindings().resolveFullTrustWindowOfSender?.(event.sender)
  )
  await visitPtyProcessListingsInBatches(
    scope === undefined
      ? registeredPtyProviders()
      : [
          {
            provider: getProvider(getConnectionExecutionHostId(scope.connectionId)),
            hostId: getConnectionExecutionHostId(scope.connectionId)
          }
        ],
    ({ provider, hostId }) => {
      assertResourceViewVisible(event, viewAdmission)
      if (diagnostic && hostId === LOCAL_EXECUTION_HOST_ID) {
        return provider.listProcesses({ includeUnrouted: true })
      }
      return hostId === LOCAL_EXECUTION_HOST_ID || scope !== undefined
        ? provider.listProcesses()
        : provider.listProcesses().catch(() => [])
    },
    ({ provider, hostId }, sessions) => {
      const seen = new Set<string>()
      const duplicated = new Set<string>()
      for (const session of sessions) {
        if (seen.has(session.id)) {
          duplicated.add(session.id)
        }
        seen.add(session.id)
      }
      for (const rawSession of sessions) {
        // The owner's window lists their own terminals alone (its Resource Manager, its Home's
        // activation gate); a teammate's own runs in the Home but is never the owner's.
        if (isTeammatePty(rawSession.id, ownerView.ptyRecordOf(rawSession.id) ?? rawSession)) {
          continue
        }
        const session = admission.admit(rawSession)
        const fencedTermination =
          !duplicated.has(session.id) &&
          hostId === LOCAL_EXECUTION_HOST_ID &&
          provider.supportsFencedTermination?.(session.id) === true
        // Diagnostic rows include unrouted peers and cannot establish an owner.
        if (!diagnostic && !duplicated.has(session.id) && !ptyOwnership.has(session.id)) {
          ptyOwnership.set(session.id, hostId)
        }
        // The live holder, or live main by default: the same lookup pty:kill refuses other senders by.
        const holder = fullWindowSender ? resolvePtyHolderWindow(session.id) : null
        deduped.set(diagnostic ? ptySessionIdentity(session) : session.id, {
          id: session.id,
          ...(session.inventorySourceId !== undefined
            ? { inventorySourceId: session.inventorySourceId }
            : {}),
          ...(session.routed !== undefined ? { routed: session.routed } : {}),
          cwd: session.cwd,
          title: session.title,
          ...(session.foregroundProcess ? { foregroundProcess: session.foregroundProcess } : {}),
          ...(session.rootProcessId !== undefined && session.rootProcessId > 0
            ? { rootProcessId: session.rootProcessId }
            : {}),
          ...(session.incarnationId ? { incarnationId: session.incarnationId } : {}),
          fencedTermination,
          ...(diagnostic && {
            idleFencedTermination:
              fencedTermination && provider.supportsFencedTermination?.(session.id, true) === true
          }),
          ...(session.worktreeId !== undefined ? { worktreeId: session.worktreeId } : {}),
          ...(session.paneKey !== undefined ? { paneKey: session.paneKey } : {}),
          ...(session.exiting === true ? { exiting: true as const } : {}),
          ...(holder && holder.webContents !== event.sender
            ? { heldByOtherWindow: true as const }
            : {}),
          // During restore, claims provide liveness evidence; only listing-capable providers can prove ownership absent (#8459).
          agentOwnership:
            (session.agentSessionOwners?.length ?? 0) > 0
              ? 'present'
              : !duplicated.has(session.id) &&
                  provider.providesAgentSessionOwnerListings?.(session.id) === true
                ? 'absent'
                : 'unknown'
        })
      }
    }
  )
  return Array.from(deduped.values())
}
