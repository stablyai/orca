import { useRef } from 'react'
import { Badge } from '../../ui/badge'
import { translate } from '../../../i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useOrcaProfileAuthStatusRefresh } from '@/components/orca-profiles/use-orca-profile-auth-status-refresh'
import { cn } from '@/lib/class-names'
import { useOrcaTeamFeatureBlocked } from '@/lib/orca-team-policy'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '#shared/orca-profiles/orca-cloud-team-policy'
import type { MobileRelayStatus } from '#shared/remote-runtime/relay/mobile-relay-status'
import type { MobileRelayMintFailure } from '#shared/remote-runtime/relay/mobile-relay-mint-failure'
import type { MobilePairingConnectionMode } from '#shared/remote-runtime/pairing/mobile-pairing-connection-mode'
import { MobilePairingPathOption } from './MobilePairingPathOption'
import { MobileRelaySignInPanel } from './MobileRelaySignInPanel'
import { relayClockSkewMessage } from '../relay-clock-skew-message'
import { relayMintFailureReason, relayOfflineReason } from '../relay-unavailable-reason'
import { useMobileRelayStatus } from '../use-mobile-relay-status'
import { RelayUnavailableBadge } from './RelayUnavailableBadge'

function relayStatusLabel(
  status: Exclude<MobileRelayStatus, 'offline'>,
  t: Translate = translate
): string {
  if (status === 'registered') {
    return t('auto.components.settings.MobilePairingConnectionOptions.ready', 'Ready')
  }
  if (status === 'connecting') {
    return t('auto.components.settings.MobilePairingConnectionOptions.connecting', 'Connecting')
  }
  if (status === 'standby') {
    return t('auto.components.settings.MobilePairingConnectionOptions.available', 'Available')
  }
  return t('auto.components.settings.MobilePairingConnectionOptions.reconnecting', 'Reconnecting')
}

// Show the landed Relay cell for support; the scheme offers no actionable detail.
function relayCellLabel(cellUrl: string): string | null {
  try {
    return new URL(cellUrl).host || null
  } catch {
    return null
  }
}

export function MobilePairingConnectionOptions({
  value,
  onChange,
  compact = false,
  relayMintFailure = null,
  relayMintRetrying = false
}: {
  value: MobilePairingConnectionMode
  onChange: (value: MobilePairingConnectionMode) => void
  compact?: boolean
  /** Shows Unavailable on the Relay row (mint failed; no QR). */
  relayMintFailure?: MobileRelayMintFailure | null
  relayMintRetrying?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const authStatus = useAppStoreKey('orcaProfileAuthStatus')
  const relayBlocked = useOrcaTeamFeatureBlocked(ORCA_CLOUD_TEAM_POLICY_FLAGS.mobileRelay)
  const relayStatus = useMobileRelayStatus()
  const signedIn = authStatus?.state === 'connected'
  const reconnectRequired = authStatus?.state === 'reconnect-required'
  // Unconfigured builds have no Relay sign-in endpoint; mark unavailable instead of offering a dead CTA.
  const configured = authStatus?.configured !== false
  const needsSignIn = value === 'automatic' && !signedIn && configured
  // Availability is a property of the build, not of the current selection.
  const relayUnavailable = relayBlocked || (!signedIn && !configured)
  const relayDisabled = relayMintRetrying || relayUnavailable
  const optionRefs = useRef<Record<MobilePairingConnectionMode, HTMLDivElement | null>>({
    automatic: null,
    'local-only': null
  })

  // Wrap/focus radio arrow navigation, but leave nested Sign in controls’ arrows untouched.
  const handleArrowKeys = (event: React.KeyboardEvent): void => {
    if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) {
      return
    }
    const target = event.target
    if (!(target instanceof HTMLElement) || !target.closest('[role="radio"]')) {
      return
    }
    if (relayDisabled && value !== 'automatic') {
      return
    }
    event.preventDefault()
    const next: MobilePairingConnectionMode =
      relayDisabled || value === 'automatic' ? 'local-only' : 'automatic'
    onChange(next)
    optionRefs.current[next]?.focus()
  }

  const relayCell = relayStatus.cellUrl ? relayCellLabel(relayStatus.cellUrl) : null
  const relayDescription = relayBlocked
    ? t('settings.mobile.teamDisabledRelay', 'Orca Relay is turned off by your team. Use LAN.')
    : relayUnavailable
      ? t(
          'auto.components.settings.MobilePairingConnectionOptions.relayUnavailable',
          'Orca Relay isn’t available in this build. Use LAN.'
        )
      : t(
          'auto.components.settings.MobilePairingConnectionOptions.anywhereDescription',
          'Phone can be on cellular or any Wi‑Fi. Sign-in required for Relay only.'
        )

  useOrcaProfileAuthStatusRefresh()

  return (
    <div className={cn('space-y-2', compact && 'space-y-1.5')}>
      <div
        role="radiogroup"
        aria-label={t(
          'auto.components.settings.MobilePairingConnectionOptions.pathGroup',
          'How the phone reaches this computer'
        )}
        onKeyDown={handleArrowKeys}
        className="overflow-hidden rounded-md border border-border"
      >
        <MobilePairingPathOption
          selected={value === 'automatic'}
          tabIndex={value === 'automatic' && !relayDisabled ? 0 : -1}
          disabled={relayDisabled}
          positionInSet={1}
          setSize={2}
          optionRef={(el) => {
            optionRefs.current.automatic = el
          }}
          onSelect={() => onChange('automatic')}
          title={t(
            'auto.components.settings.MobilePairingConnectionOptions.anywhereTitle',
            'Orca Relay'
          )}
          description={relayDescription}
          trailing={
            relayUnavailable ? (
              <RelayUnavailableBadge />
            ) : signedIn && value === 'automatic' ? (
              relayMintRetrying ? (
                <Badge variant="compactOutline">
                  {t(
                    'auto.components.settings.MobilePairingConnectionOptions.retrying',
                    'Retrying'
                  )}
                </Badge>
              ) : relayMintFailure ? (
                <RelayUnavailableBadge reason={relayMintFailureReason(relayMintFailure, t)} />
              ) : relayStatus.status === 'offline' ? (
                <RelayUnavailableBadge reason={relayOfflineReason(relayStatus, t)} />
              ) : (
                <Badge variant="compactOutline">{relayStatusLabel(relayStatus.status, t)}</Badge>
              )
            ) : null
          }
        />
        {needsSignIn ? <MobileRelaySignInPanel reconnectRequired={reconnectRequired} /> : null}
        {signedIn &&
        value === 'automatic' &&
        relayMintFailure === null &&
        relayStatus.clockOffsetMs !== undefined ? (
          <p className="border-t border-border/60 px-3 py-2 text-xs text-destructive" role="alert">
            {relayClockSkewMessage(relayStatus.clockOffsetMs, t)}
          </p>
        ) : null}
        {value === 'automatic' && relayCell ? (
          <p
            className="border-t border-border/60 py-2 pl-10 pr-3 text-xs text-muted-foreground"
            data-testid="relay-cell-line"
          >
            {t('auto.components.settings.MobilePairingConnectionOptions.relayCell', 'Relay cell')}
            {`: ${relayCell}`}
          </p>
        ) : null}
        <div className="border-t border-border" />
        <MobilePairingPathOption
          selected={value === 'local-only'}
          tabIndex={value === 'local-only' || relayDisabled ? 0 : -1}
          positionInSet={2}
          setSize={2}
          optionRef={(el) => {
            optionRefs.current['local-only'] = el
          }}
          onSelect={() => onChange('local-only')}
          title={t('auto.components.settings.MobilePairingConnectionOptions.localTitle', 'LAN')}
          description={t(
            'auto.components.settings.MobilePairingConnectionOptions.localDescription',
            'Phone must be on this Wi‑Fi or connected through Tailscale. No account needed.'
          )}
        />
      </div>
    </div>
  )
}
