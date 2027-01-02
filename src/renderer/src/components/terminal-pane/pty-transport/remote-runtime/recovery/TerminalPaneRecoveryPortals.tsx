import { Suspense, useCallback, useState } from 'react'
import { createPortal } from 'react-dom'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'
import type { PtyTransport } from '../../pty-transport-types'
import { useWslHostUnavailableReason } from '../../../../../runtime/hosts/wsl/wsl-host-availability'
import { usePairingRefusal } from './use-pairing-refusal'
import { CalmRemoteRuntimeReconnectBanner } from './TerminalRemoteRuntimeReconnectBanner'
// Not lazy: Orca Web would load it from the server that just went down.
import { RemoteServerOutageNotice } from '../../recovery/server-outage/RemoteServerOutageNotice'
import { useRetryingServerOutage } from '../../recovery/server-outage/remote-server-outage'
import { useWorkspaceRuntimeEnvironmentId } from '../../../../../lib/workspace/ownership/workspace-runtime-environment'
import {
  usePublishRemoteServerNoticeShowing,
  useRemoteServerNoticeClaim
} from '../../recovery/server-outage/remote-server-notice-claims'
import { useRelayedHostPairing } from '../../recovery/wsl/use-relayed-host-pairing'
import { useRetryPanesWhenWslHostReturns } from '../../recovery/wsl/use-wsl-host-return-retry'
import { WslHostStartingCard } from '../../recovery/wsl/WslHostStartingCard'
import { useWslHostStartingPanes } from '../../recovery/wsl/use-wsl-host-starting-panes'
import { useCalmStatusReveal } from '@/runtime/hosts/connections/use-calm-status-reveal'
import {
  selectWslHostWait,
  wslHostConnectKeys
} from '@/runtime/hosts/wsl/wsl-host-awaiting-user-connect'
import { appStoreActions } from '@/store/actions'
import { useAppStoreFieldsWhen, useAppStoreKey } from '@/store/use-app-store-keys'
import { hasLeftoverServerFiles } from '@/runtime/hosts/wsl/wsl-host-set-aside'
import {
  failedUserStartDistro,
  paneShowsWslHostStoppedCard
} from '@/runtime/hosts/wsl/wsl-host-stopped-status'
import { useWslStartCardInView } from '@/runtime/hosts/wsl/wsl-start-card-in-view'
import { pairingEnvironmentId } from '#shared/remote-runtime/relay/relayed-wsl-host-id'
import { withoutWslHostRefusalLines } from '#shared/remote-runtime/wsl-hosts/wsl-host-stopped-message'
import { mapPaneTerminalErrors } from '../../../errors/terminal-error-accumulation'
import type { TerminalPaneController } from '../../../controller/use-terminal-pane-controller'

const WslHostStoppedCard = lazy(() =>
  import('../../recovery/wsl/WslHostStoppedCard').then((module) => ({
    default: module.WslHostStoppedCard
  }))
)

const WslHostSetAsideCard = lazy(() =>
  import('../../recovery/wsl/WslHostSetAsideCard').then((module) => ({
    default: module.WslHostSetAsideCard
  }))
)
const PaneServerRepairDialog = lazy(() =>
  import('./PaneServerRepairDialog').then((module) => ({ default: module.PaneServerRepairDialog }))
)

/** Reconnect connects first a server that refused pairing or one waiting on the user's
 *  Connect, signs in SSH hosts awaiting credentials, or otherwise retries the pane. */
export function createPaneRecoveryReconnect(
  getTransport: () => PtyTransport | undefined,
  connectFirstEnvironmentId: string | null,
  awaitingSignIn = false
): () => void {
  return () => {
    const retry = (): void => {
      const transport = getTransport()
      // Why the wake first: Reconnect is the user's gesture, and only a wake fires a retry parked inside the automatic window.
      transport?.wakeForUse?.(true)
      transport?.retryRecovery?.(true)
    }
    // Why connect first: it pairs again, or makes the user's connect, which a pane retry alone does not.
    if (connectFirstEnvironmentId) {
      void window.api.runtimeEnvironments
        .connect({ selector: connectFirstEnvironmentId })
        .catch(() => undefined)
        .finally(retry)
      return
    }
    const signInEnvironmentId = awaitingSignIn ? getTransport()?.getRuntimeEnvironmentId?.() : null
    if (signInEnvironmentId) {
      // Do not retry rejected sign-in into another prompt; successful control-ready revival starts the pane.
      void window.api.runtimeEnvironments
        .connect({ selector: signInEnvironmentId })
        .then((response) => {
          if (response.ok) {
            retry()
          }
        })
        .catch(() => undefined)
      return
    }
    retry()
  }
}

// Why only when unknown: a bridged pane reports null on purpose and must not borrow the owner's server.
const paneServer = (transport: PtyTransport | undefined, owner: string | null): string | null =>
  transport?.getRuntimeEnvironmentId ? transport.getRuntimeEnvironmentId() : owner

export function TerminalPaneRecoveryPortals({
  controller
}: {
  controller: TerminalPaneController
}): React.JSX.Element | null {
  const { managedPanes, paneTransportsRef, ptyRecoveryStatesByPaneId, showSshReconnectOverlay } =
    controller
  const wslHostUnavailable = useWslHostUnavailableReason(controller.worktreeId)
  const ownerEnvironmentId = useWorkspaceRuntimeEnvironmentId(controller.worktreeId)
  const refusal = usePairingRefusal(ownerEnvironmentId)
  const [repairPane, setRepairPane] = useState<ManagedPane | null>(null)
  const pairingRefusedEnvironmentId = refusal ? ownerEnvironmentId : null
  const serverReplaced = refusal === 'server-replaced'
  // Why Settings, not Connect: SSH access alone can't pair with the host's new server key.
  const openReplacedServerSettings = useCallback(() => {
    if (!pairingRefusedEnvironmentId) {
      return
    }
    appStoreActions.openSettingsTarget({
      pane: 'servers',
      repoId: null,
      sectionId: pairingRefusedEnvironmentId
    })
    appStoreActions.openSettingsPage()
  }, [pairingRefusedEnvironmentId])
  // One subscription for both the card and the retry: one listener per mounted surface.
  const ownerWslHost = useAppStoreKey('wslHostStatuses', (wslHostStatuses) =>
    ownerEnvironmentId ? wslHostStatuses[ownerEnvironmentId] : undefined
  )
  const failedStartDistro = failedUserStartDistro(ownerWslHost)
  const startableWslDistro =
    ownerWslHost?.state === 'distro-stopped' ? ownerWslHost.distro : failedStartDistro
  const distroToSetAside = hasLeftoverServerFiles(ownerWslHost) ? ownerWslHost?.distro : undefined
  const waitFor = useAppStoreFieldsWhen(
    ownerEnvironmentId !== null,
    wslHostConnectKeys,
    (state) => selectWslHostWait(state, ownerEnvironmentId),
    null
  )
  const awaitingConnect = waitFor === 'connect'
  // Only connecting the paired computer lifts a disconnect that also holds its relayed WSL hosts.
  const pairedEnvironmentId = ownerEnvironmentId && pairingEnvironmentId(ownerEnvironmentId)
  // Main refuses all calls to a server the user disconnected, so a pane retry alone does nothing.
  const disconnectedByUser = useAppStoreKey('runtimeStatusByEnvironmentId', (statuses) =>
    pairedEnvironmentId ? statuses.get(pairedEnvironmentId)?.snapshot?.retired === true : false
  )
  // Even while Connect is running or has failed, refused panes wait for Ready.
  const refusingUntilReady = waitFor !== null
  const { setTerminalError, setTerminalErrorsByPaneId } = controller
  const ownerWslDistro = ownerWslHost?.distro ?? null
  // Why scoped to this host's distro: a pane on another, still-refused host keeps its line.
  const clearHostRefusalErrors = useCallback(() => {
    if (!ownerWslDistro) {
      return
    }
    const strip = (error: string): string | null =>
      withoutWslHostRefusalLines(error, ownerWslDistro)
    setTerminalError((current) => (current === null ? null : strip(current)))
    setTerminalErrorsByPaneId((current) => mapPaneTerminalErrors(current, strip))
  }, [ownerWslDistro, setTerminalError, setTerminalErrorsByPaneId])
  const relayedPairing = useRelayedHostPairing(ownerEnvironmentId)
  useRetryPanesWhenWslHostReturns(
    ownerEnvironmentId,
    ownerWslHost?.state ?? relayedPairing.state,
    // A host held back by leftover files dead-ends its panes until it is ready too.
    // So do panes opened after a failed start, which never saw the stop.
    refusingUntilReady ||
      distroToSetAside !== undefined ||
      failedStartDistro !== null ||
      relayedPairing.refused,
    paneTransportsRef,
    clearHostRefusalErrors
  )
  // After the retry above: it reopens the panes this then waits for.
  const isStartingPane = useWslHostStartingPanes(ownerWslHost, controller)
  const isolated = controller.isolatedPaneKey !== null
  // Why: a pane waiting for SSH sign-in says so itself; "reconnecting" over it would be false.
  const awaitingSignInHere = managedPanes.some(
    (pane) => ptyRecoveryStatesByPaneId[pane.id]?.reason === 'ssh-sign-in'
  )
  // Why not isolated panes: an Activity thread shows one pane away from this tab's surface.
  const canSpeak =
    controller.isVisible &&
    !isolated &&
    !showSshReconnectOverlay &&
    !awaitingSignInHere &&
    !wslHostUnavailable &&
    // Why: "retrying automatically" would be false; each pane offers Start instead.
    startableWslDistro === null &&
    !managedPanes.some((pane) => isStartingPane(pane.id)) &&
    distroToSetAside === undefined &&
    pairingRefusedEnvironmentId === null
  useWslStartCardInView(
    ownerEnvironmentId,
    () =>
      !showSshReconnectOverlay &&
      managedPanes.some(
        (pane) =>
          controller.isPaneInView(pane.id) &&
          paneShowsWslHostStoppedCard({
            wslHostUnavailable: wslHostUnavailable !== null,
            stoppedWslDistro: ownerWslDistro,
            ownerEnvironmentId,
            paneEnvironmentId: paneServer(
              paneTransportsRef.current.get(pane.id),
              ownerEnvironmentId
            )
          })
      )
  )
  const serverDown = useRetryingServerOutage(ownerEnvironmentId)
  const notice = useRemoteServerNoticeClaim(ownerEnvironmentId, serverDown, canSpeak)
  const [noticeEnvironmentId, setNoticeEnvironmentId] = useState<string | null>(null)
  if (notice.speaks && ownerEnvironmentId !== noticeEnvironmentId) {
    setNoticeEnvironmentId(ownerEnvironmentId)
  }
  const revealed = useCalmStatusReveal(notice.speaks, false, notice.since)
  // Hold only on the eligible outage leader; hidden/sign-in/WSL surfaces and handoffs must not overlap another notice or card.
  const [handedOff, setHandedOff] = useState(false)
  if (notice.speaks && handedOff) {
    setHandedOff(false)
  } else if (!notice.speaks && serverDown && revealed.visible && !handedOff) {
    setHandedOff(true)
  }
  const noticeReveal =
    canSpeak && !handedOff && (notice.speaks || !serverDown)
      ? revealed
      : { visible: false, downSince: null }
  usePublishRemoteServerNoticeShowing(noticeEnvironmentId, noticeReveal.visible)
  if (showSshReconnectOverlay) {
    return null
  }
  return (
    <>
      {noticeEnvironmentId ? (
        <RemoteServerOutageNotice
          key={noticeEnvironmentId}
          environmentId={noticeEnvironmentId}
          reveal={noticeReveal}
        />
      ) : null}
      {managedPanes.map((pane) => {
        const recoveryState = ptyRecoveryStatesByPaneId[pane.id]
        const awaitingSignIn = recoveryState?.reason === 'ssh-sign-in'
        const paneEnvironmentId = paneServer(
          paneTransportsRef.current.get(pane.id),
          ownerEnvironmentId
        )
        const onReconnect = createPaneRecoveryReconnect(
          () => paneTransportsRef.current.get(pane.id),
          pairingRefusedEnvironmentId ??
            (awaitingConnect || disconnectedByUser ? pairedEnvironmentId : null),
          awaitingSignIn
        )
        // Why with or without a recovery: a stopped distro's pane is dead either way, and only Start revives it.
        if (
          startableWslDistro !== null &&
          ownerEnvironmentId !== null &&
          paneShowsWslHostStoppedCard({
            wslHostUnavailable: wslHostUnavailable !== null,
            stoppedWslDistro: startableWslDistro,
            ownerEnvironmentId,
            paneEnvironmentId
          })
        ) {
          return createPortal(
            <Suspense fallback={null}>
              <WslHostStoppedCard
                environmentId={ownerEnvironmentId}
                distro={startableWslDistro}
                startFailed={failedStartDistro !== null}
                // The button goes at once, so the terminal takes the focus now, never later from elsewhere.
                onStart={() => pane.terminal.focus()}
                onStarted={onReconnect}
              />
            </Suspense>,
            pane.container,
            `wsl-host-stopped-${pane.id}`
          )
        }
        if (
          ownerWslHost &&
          isStartingPane(pane.id) &&
          paneShowsWslHostStoppedCard({
            wslHostUnavailable: wslHostUnavailable !== null,
            stoppedWslDistro: ownerWslHost.distro,
            ownerEnvironmentId,
            paneEnvironmentId
          })
        ) {
          return createPortal(
            // Why not lazy: while its chunk loads, the pane would look ready.
            <WslHostStartingCard distro={ownerWslHost.distro} />,
            pane.container,
            `wsl-host-starting-${pane.id}`
          )
        }
        if (
          distroToSetAside !== undefined &&
          ownerEnvironmentId !== null &&
          paneShowsWslHostStoppedCard({
            wslHostUnavailable: wslHostUnavailable !== null,
            stoppedWslDistro: distroToSetAside,
            ownerEnvironmentId,
            paneEnvironmentId
          })
        ) {
          return createPortal(
            <Suspense fallback={null}>
              <WslHostSetAsideCard environmentId={ownerEnvironmentId} distro={distroToSetAside} />
            </Suspense>,
            pane.container,
            `wsl-host-set-aside-${pane.id}`
          )
        }
        // Why mounted with no recovery: the banner's minimum time and hold outlive the recovery itself.
        return createPortal(
          <CalmRemoteRuntimeReconnectBanner
            // Why per pane, not per epoch: a Reconnect click opens a new epoch and must not hide the banner again.
            key={`remote-runtime-reconnect-${pane.id}`}
            recovery={recoveryState && recoveryState.reason !== 'ownership' ? recoveryState : null}
            environmentId={paneEnvironmentId}
            // Why stopped panes too: a card flashing over the notice's hold is the overlap this avoids.
            heldByServer={
              !isolated &&
              !awaitingSignIn &&
              !wslHostUnavailable &&
              pairingRefusedEnvironmentId === null &&
              notice.quiet &&
              paneEnvironmentId === ownerEnvironmentId
            }
            onReconnect={onReconnect}
            wslHostUnavailable={wslHostUnavailable}
            pairingRefused={pairingRefusedEnvironmentId !== null}
            onOpenReplacedServerSettings={serverReplaced ? openReplacedServerSettings : null}
            onRepair={refusal === 'needs-link' ? () => setRepairPane(pane) : null}
            awaitingSignIn={awaitingSignIn}
          />,
          pane.container,
          `remote-runtime-reconnect-${pane.id}`
        )
      })}
      {repairPane && ownerEnvironmentId ? (
        <Suspense fallback={null}>
          <PaneServerRepairDialog
            environmentId={ownerEnvironmentId}
            onClose={() => setRepairPane(null)}
            onRestoreTerminalFocus={() => repairPane.terminal.focus()}
          />
        </Suspense>
      ) : null}
    </>
  )
}
