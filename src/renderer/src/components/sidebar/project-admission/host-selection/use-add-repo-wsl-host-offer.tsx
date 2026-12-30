import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { AddRepoExistingWorkspaceSource } from '../../../../../../shared/telemetry/schemas/telemetry-property-schemas'
import { AddRepoWslHostOffer } from './AddRepoWslHostOffer'
import { AddRepoExistingWslHostOffer } from './AddRepoExistingWslHostOffer'
import type { DroppedHostPath } from '@/runtime/hosts/wsl/add-repo-wsl-host-folder-picker'
import {
  existingWslHostOfferFor,
  readExistingWslHosts,
  readWslHostOfferGate,
  shouldOfferWslHost,
  wslHostOfferFor,
  type ExistingWslHostOffer
} from '@/runtime/hosts/wsl/wsl-host-offer'
import type { WslHostOffer } from '@/runtime/hosts/wsl/wsl-host-offer-actions'
import { isSavedLocalProject } from './offline-wsl-folders'
import { resolveWslMappedDrivePath } from './wsl-mapped-drive-path'
import { wslHostOfferProjectRef } from '../../../wsl-move/wsl-host-offer-move'

/** `hostOnly`: the WSL bridge is offline, so only the distro's host can take the folder. */
type PendingOffer = { hostOnly: boolean; request: number } & (
  | ({ kind: 'run-host' } & WslHostOffer)
  | ({
      kind: 'existing-host'
      path: string
      source: AddRepoExistingWorkspaceSource
    } & ExistingWslHostOffer)
)

/** Holds a local `\\wsl.localhost` (or distro-mapped drive) add to offer its distro as a host. */
export function useAddRepoWslHostOffer(
  isOpen: boolean,
  {
    selectedHostId,
    requestedHostId,
    handleSelectAddProjectHost: selectHost,
    // Starts a host that is not selectable yet; the user's click is what may start its distro.
    handleConnectAddProjectHost: connectHost
  }: {
    selectedHostId: ExecutionHostId | null
    requestedHostId: ExecutionHostId
    handleSelectAddProjectHost: (hostId: ExecutionHostId) => Promise<boolean>
    handleConnectAddProjectHost: (hostId: ExecutionHostId) => Promise<boolean>
  },
  droppedHostPath: DroppedHostPath | null
): {
  /** `isCurrent` is false once the add it answers for was closed or superseded. */
  offer: (
    path: string,
    source: AddRepoExistingWorkspaceSource,
    isCurrent?: () => boolean
  ) => Promise<boolean>
  notice: (
    addLocalPath: (path: string, source: AddRepoExistingWorkspaceSource) => Promise<unknown>
  ) => ReactNode
  /** The newest of "Add on host" and a drop onto a host, prefilled once that host is selected. */
  hostPath: DroppedHostPath | null
} {
  const t = useTranslate()
  const [pending, setPending] = useState<PendingOffer | null>(null)
  const [hostPath, setHostPath] = useState<DroppedHostPath | null>(null)
  const [wasOpen, setWasOpen] = useState(isOpen)
  // Closing the dialog drops the offer (adjusted during render, not in an effect).
  if (wasOpen !== isOpen) {
    setWasOpen(isOpen)
    if (!isOpen) {
      setPending(null)
      setHostPath(null)
    }
  }
  // A later drop supersedes an earlier "Add on host" choice.
  const [seenDrop, setSeenDrop] = useState(droppedHostPath)
  if (seenDrop !== droppedHostPath) {
    setSeenDrop(droppedHostPath)
    setHostPath(null)
  }
  // Each offer, close, reopen and host choice starts a new request; only the newest may show.
  // Not the selected host settling: that would drop the add it answers for without a word.
  const requestRef = useRef(0)
  const requestScopeRef = useRef<string | null>(null)
  useEffect(() => {
    // Why compare: an effect re-run with the same scope (StrictMode, a remount) is no new request.
    const scope = `${isOpen}:${requestedHostId}`
    if (requestScopeRef.current !== scope) {
      requestScopeRef.current = scope
      requestRef.current += 1
    }
  }, [isOpen, requestedHostId])
  const offer = useCallback(
    async (
      path: string,
      source: AddRepoExistingWorkspaceSource,
      isCurrent: () => boolean = () => true
    ): Promise<boolean> => {
      const request = ++requestRef.current
      if (selectedHostId !== LOCAL_EXECUTION_HOST_ID) {
        return false
      }
      const before = useAppStore.getState()
      const hosts = readExistingWslHosts(before)
      // Only a path an offer could take asks main; ordinary adds never wait on it.
      const hostOnly = before.wslBridgeOffline
      const mightOffer =
        hostOnly || hosts.length > 0 || shouldOfferWslHost(readWslHostOfferGate(before))
      const sharePath = mightOffer ? await resolveWslMappedDrivePath(path) : null
      if (request !== requestRef.current || !isCurrent()) {
        // Closed, re-hosted or superseded while main resolved the drive: nothing to offer or add.
        return true
      }
      // Already saved at its drive spelling: the add finds that project, never a second copy.
      if (
        hostOnly ? isSavedLocalProject(path, sharePath) : sharePath && wslHostOfferProjectRef(path)
      ) {
        return false
      }
      const offerPath = sharePath ?? path
      const state = sharePath ? useAppStore.getState() : before
      // A distro that already runs as a host offers that host, not a second one.
      const existing = existingWslHostOfferFor(
        offerPath,
        sharePath ? readExistingWslHosts(state) : hosts
      )
      if (existing) {
        setPending({ kind: 'existing-host', path, source, hostOnly, request, ...existing })
        return true
      }
      const gate = readWslHostOfferGate(state)
      // A past "Add on this computer" can't hold here: this computer no longer takes the folder.
      const distro = wslHostOfferFor(offerPath, hostOnly ? { ...gate, dismissed: false } : gate)
      if (!distro) {
        return false
      }
      // Accepting adds the share spelling, the one a move onto the host can take.
      setPending({
        kind: 'run-host',
        path,
        distro,
        source,
        hostOnly,
        request,
        ...(sharePath ? { sharePath } : {})
      })
      return true
    },
    [selectedHostId]
  )
  // Read at use: a host added by this offer is selectable only in a later render.
  const hostActionsRef = useRef({ selectHost, connectHost })
  useLayoutEffect(() => {
    hostActionsRef.current = { selectHost, connectHost }
  }, [connectHost, selectHost])
  const addOnHost = useCallback(
    async (target: ExistingWslHostOffer, addNow: boolean): Promise<void> => {
      setHostPath({
        hostId: target.hostId,
        path: target.linuxPath,
        ...(addNow ? { addNow: true } : {})
      })
      const { selectHost, connectHost } = hostActionsRef.current
      if ((await selectHost(target.hostId)) || (await connectHost(target.hostId))) {
        setPending(null)
        return
      }
      // Keep the offer so the user can retry or add it on this computer instead.
      setHostPath(null)
    },
    []
  )
  const addOnNewHost = async (offer: WslHostOffer & { request: number }): Promise<void> => {
    if (offer.request !== requestRef.current) {
      // Closed or re-hosted while the distro was set up: the host stays, nothing is added.
      return
    }
    const state = useAppStore.getState()
    const target = existingWslHostOfferFor(
      offer.sharePath ?? offer.path,
      readExistingWslHosts(state)
    )
    if (!target) {
      throw new Error(
        t(
          'auto.components.sidebar.useAddRepoHostSelection.wslConnectionFailed',
          'Couldn’t start the WSL host.'
        )
      )
    }
    await addOnHost(target, true)
  }
  return {
    offer,
    hostPath: hostPath ?? droppedHostPath,
    notice: (addLocalPath) => {
      if (!pending || selectedHostId !== LOCAL_EXECUTION_HOST_ID) {
        return null
      }
      const onSettled = (): void => setPending(null)
      return pending.kind === 'existing-host' ? (
        <AddRepoExistingWslHostOffer
          key={pending.path}
          distro={pending.distro}
          hostOnly={pending.hostOnly}
          onAddOnHost={() => addOnHost(pending, pending.hostOnly)}
          onAddOnThisComputer={() => {
            onSettled()
            void addLocalPath(pending.path, pending.source)
          }}
        />
      ) : (
        <AddRepoWslHostOffer
          key={pending.path}
          offer={pending}
          addOnNewHost={pending.hostOnly ? () => addOnNewHost(pending) : null}
          onSettled={onSettled}
          addLocalPath={addLocalPath}
        />
      )
    }
  }
}
