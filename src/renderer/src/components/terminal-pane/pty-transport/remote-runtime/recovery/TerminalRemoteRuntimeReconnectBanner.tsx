import { useLayoutEffect, useState } from 'react'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { useCalmStatusReveal } from '@/runtime/hosts/connections/use-calm-status-reveal'
import { describeServerTooOld } from '@/runtime/hosts/display/runtime-host-copy'
import { useRuntimeHostStatusSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import {
  updateOldServerAction,
  useOutdatedServers
} from '@/runtime/hosts/updates/use-outdated-servers'
import { isRuntimeServerTooOld } from '#shared/execution-host/runtime-execution-host-health'
import type { RuntimeEnvironmentStatus } from '#shared/remote-runtime/host-status/runtime-host-status'
import type { VisiblePtyRecoveryState } from './terminal-remote-runtime-recovery-ui-state'
import type { WslHostUnavailableReason } from '../../../../../runtime/hosts/wsl/wsl-host-availability'
import { runtimeHostBlockedCopy } from '@/components/status-bar/host-connections/remote-host-connection-status'
import { WslHostUnavailableBanner } from '../../recovery/wsl/WslHostUnavailableBanner'
import { RemoteRuntimeRecoveryCard } from './RemoteRuntimeRecoveryCard'
import { paneRecoveryCause, remoteRuntimeRecoveryCopy } from './remote-runtime-recovery-copy'
import { useRecoveryServerDetails } from '../../recovery/server-outage/remote-server-outage'

type BannerProps = {
  recovery: Pick<VisiblePtyRecoveryState, 'phase' | 'cause' | 'waiting' | 'waitReason' | 'failure'>
  serverName: string
  onReconnect: () => void
  downSince?: number | null
  tailscaleHost?: string | null
  /** The pane's WSL host cannot run: nothing is retrying, so say why instead. */
  wslHostUnavailable?: WslHostUnavailableReason | null
  /** The pane's server refuses this computer; for a managed one, pairing again over SSH failed. */
  pairingRefused?: boolean
  /** Opens Settings on the pane's server when its host now runs another server: Forget, then Connect. */
  onOpenReplacedServerSettings?: (() => void) | null
  /** Opens Re-pair when only a new pairing link brings the pane's server back. */
  onRepair?: (() => void) | null
  /** Main refused because the SSH host is waiting for the user to sign in; it resumes after. */
  awaitingSignIn?: boolean
}

function reconnectAction(
  onReconnect: () => void,
  t: Translate = translate
): { label: string; onClick: () => void } {
  return {
    label: t(
      'auto.components.terminal.pane.TerminalRemoteRuntimeReconnectBanner.reconnectButton',
      'Reconnect'
    ),
    onClick: onReconnect
  }
}

export function TerminalRemoteRuntimeReconnectBanner({
  recovery,
  serverName,
  onReconnect,
  downSince = null,
  tailscaleHost = null,
  wslHostUnavailable = null,
  pairingRefused = false,
  onOpenReplacedServerSettings = null,
  onRepair = null,
  awaitingSignIn = false
}: BannerProps): React.JSX.Element {
  const t = useTranslate()
  if (wslHostUnavailable) {
    return <WslHostUnavailableBanner reason={wslHostUnavailable} />
  }
  if (pairingRefused && onOpenReplacedServerSettings) {
    return (
      <RemoteRuntimeRecoveryCard
        icon="stopped"
        data={{ 'data-terminal-remote-runtime-reconnect-banner': 'server-replaced' }}
        title={t(
          'auto.components.terminal.pane.TerminalRemoteRuntimeReconnectBanner.serverReplacedTitle',
          'This host runs a different Orca server'
        )}
        body={t(
          'auto.components.terminal.pane.TerminalRemoteRuntimeReconnectBanner.serverReplacedBody',
          'Orca connects to the host as a different SSH user, or its server was reinstalled, so reconnecting can’t restore this terminal. Forget this server in Settings, then connect the SSH host to pair with its current server.'
        )}
        action={{
          label: t(
            'auto.components.terminal.pane.TerminalRemoteRuntimeReconnectBanner.serverReplacedButton',
            'Open server settings'
          ),
          onClick: onOpenReplacedServerSettings
        }}
      />
    )
  }
  if (pairingRefused && onRepair) {
    const copy = runtimeHostBlockedCopy('access-revoked', undefined, 'access-link', t)
    return (
      <RemoteRuntimeRecoveryCard
        icon="stopped"
        data={{ 'data-terminal-remote-runtime-reconnect-banner': 'access-revoked' }}
        title={copy.summary}
        body={copy.explanation}
        action={{
          label: t('auto.components.status.bar.RuntimeHostStatusRow.repair', 'Re-pair…'),
          onClick: onRepair
        }}
      />
    )
  }
  if (pairingRefused) {
    return (
      <RemoteRuntimeRecoveryCard
        icon="stopped"
        data={{ 'data-terminal-remote-runtime-reconnect-banner': 'pairing-refused' }}
        title={t(
          'auto.components.terminal.pane.TerminalRemoteRuntimeReconnectBanner.pairingRefusedTitle',
          'This host no longer accepts this computer'
        )}
        body={t(
          'auto.components.terminal.pane.TerminalRemoteRuntimeReconnectBanner.pairingRefusedBody',
          "Orca couldn't pair with it again over SSH. Nothing on the host was stopped. Reconnect to try again."
        )}
        action={reconnectAction(onReconnect, t)}
      />
    )
  }
  if (awaitingSignIn) {
    return (
      <RemoteRuntimeRecoveryCard
        icon="sign-in"
        data={{ 'data-terminal-remote-runtime-reconnect-banner': 'ssh-sign-in' }}
        title={t(
          'auto.components.terminal.pane.TerminalRemoteRuntimeReconnectBanner.signInTitle',
          'Waiting for SSH sign-in'
        )}
        body={t(
          'auto.components.terminal.pane.TerminalRemoteRuntimeReconnectBanner.signInBody',
          'This terminal continues by itself once you sign in to the host.'
        )}
        action={{
          label: t(
            'auto.components.terminal.pane.TerminalRemoteRuntimeReconnectBanner.signInButton',
            'Sign in'
          ),
          onClick: onReconnect
        }}
      />
    )
  }
  // Why not a no-pty park: the cutoff changes nothing for a pane that was already only waiting.
  if (recovery.phase === 'disconnected' && recovery.waitReason !== 'no-pty') {
    return (
      <RemoteRuntimeRecoveryCard
        icon="stopped"
        data={{ 'data-terminal-remote-runtime-reconnect-banner': 'disconnected' }}
        title={t(
          'auto.components.terminal.pane.TerminalRemoteRuntimeReconnectBanner.disconnectedTitle',
          'Remote runtime disconnected'
        )}
        body={
          recovery.failure ??
          t(
            'auto.components.terminal.pane.TerminalRemoteRuntimeReconnectBanner.disconnectedBody',
            'Automatic retries stopped. Reconnect to resume this terminal session.'
          )
        }
        tailscaleHost={tailscaleHost}
        action={reconnectAction(onReconnect, t)}
      />
    )
  }
  const cause = paneRecoveryCause(recovery)
  const copy = remoteRuntimeRecoveryCopy(cause, serverName, t)
  return (
    <RemoteRuntimeRecoveryCard
      icon={copy.retrying ? 'retrying' : 'waiting'}
      data={{
        'data-terminal-remote-runtime-reconnect-banner': recovery.phase,
        'data-terminal-remote-runtime-recovery-cause': cause
      }}
      title={copy.title}
      body={copy.body}
      // Why: a pane that only waits is not counting an outage.
      downSince={copy.retrying ? downSince : null}
      tailscaleHost={
        cause === 'connection-lost' || cause === 'waiting-for-server' ? tailscaleHost : null
      }
      action={copy.retrying ? null : reconnectAction(onReconnect, t)}
    />
  )
}

/** Delay clean reconnect notices, show actionable states immediately, and stay mounted for minimum/hold timing; heldByServer suppresses pane notices. */
export function CalmRemoteRuntimeReconnectBanner({
  recovery,
  heldByServer,
  environmentId,
  ...props
}: Omit<BannerProps, 'recovery' | 'serverName' | 'tailscaleHost' | 'downSince'> & {
  recovery: BannerProps['recovery'] | null
  heldByServer: boolean
  environmentId: string | null
}): React.JSX.Element | null {
  const [lastRecovery, setLastRecovery] = useState(recovery)
  if (recovery && recovery !== lastRecovery) {
    setLastRecovery(recovery)
  }
  const [lastNeededAction, setLastNeededAction] = useState(false)
  const active = recovery !== null
  const [recoveringSince, setRecoveringSince] = useState<number | null>(null)
  useLayoutEffect(() => {
    setRecoveringSince(active ? Date.now() : null)
  }, [active])
  const needsAction =
    active &&
    (recovery.phase === 'disconnected' ||
      Boolean(props.awaitingSignIn) ||
      Boolean(props.wslHostUnavailable) ||
      Boolean(props.pairingRefused))
  if (active && needsAction !== lastNeededAction) {
    setLastNeededAction(needsAction)
  }
  // Why the pane's own start: a pane still down when the server notice ends speaks at once.
  const reveal = useCalmStatusReveal(active && !heldByServer, needsAction, recoveringSince)
  const serverTooOld = useRuntimeHostStatusSelector(environmentId, answersAsTooOld)
  // Why without a recovery too: a pane the old server answered shows none, yet can't work.
  if (serverTooOld && !heldByServer) {
    return <ServerTooOldCard environmentId={environmentId} />
  }
  const shown = recovery ?? lastRecovery
  // Why a resolved action card goes at once: its copy would describe a state that no longer holds.
  if (heldByServer || !reveal.visible || !shown || (!active && lastNeededAction)) {
    return null
  }
  return (
    <VisibleRecoveryBanner
      {...props}
      recovery={shown}
      environmentId={environmentId}
      downSince={reveal.downSince}
    />
  )
}

function VisibleRecoveryBanner({
  environmentId,
  ...props
}: Omit<BannerProps, 'serverName' | 'tailscaleHost'> & {
  environmentId: string | null
}): React.JSX.Element {
  const { serverName, tailscaleHost } = useRecoveryServerDetails(environmentId)
  return (
    <TerminalRemoteRuntimeReconnectBanner
      {...props}
      serverName={serverName}
      tailscaleHost={tailscaleHost}
    />
  )
}

// Why only a current answer: an unreachable server may have been updated, and a recovery card can offer Reconnect.
const answersAsTooOld = (entry: RuntimeEnvironmentStatus | undefined): boolean =>
  isRuntimeServerTooOld(entry) && (entry?.snapshot?.verification ?? 'verified') === 'verified'

function ServerTooOldCard({ environmentId }: { environmentId: string | null }): React.JSX.Element {
  const t = useTranslate()
  const { serverName } = useRecoveryServerDetails(environmentId)
  // Only servers the update window lists, so not a temporary VM's.
  const updatable = useOutdatedServers().some(
    ([id, , updatableFromHere]) => id === environmentId && updatableFromHere
  )
  return (
    <RemoteRuntimeRecoveryCard
      icon="stopped"
      data={{ 'data-terminal-remote-runtime-reconnect-banner': 'server-too-old' }}
      title={t('resourceManager.serverNeedsUpdateTitle', '{{host}} needs an update', {
        host: serverName
      })}
      body={describeServerTooOld(serverName, t, updatable)}
      action={updatable ? updateOldServerAction(t) : null}
    />
  )
}
