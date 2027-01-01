import { useId, useRef } from 'react'
import { Badge } from '../../ui/badge'
import { translate } from '../../../i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useOrcaProfileAuthStatusRefresh } from '@/components/orca-profiles/use-orca-profile-auth-status-refresh'
import { cn } from '@/lib/class-names'
import { useOrcaTeamFeatureBlocked } from '@/lib/orca-team-policy'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '#shared/orca-profiles/orca-cloud-team-policy'
import type {
  MobileRelayStatus,
  MobileRelayStatusDetail
} from '#shared/remote-runtime/relay/mobile-relay-status'
import type { MobileRelayMintFailure } from '#shared/remote-runtime/relay/mobile-relay-mint-failure'
import type { MobilePairingConnectionMode } from '#shared/remote-runtime/pairing/mobile-pairing-connection-mode'
import { MobilePairingPathOption } from './MobilePairingPathOption'
import { MobileRelaySignInPanel } from './MobileRelaySignInPanel'
import { relayClockSkewMessage } from '../relay-clock-skew-message'
import { relayMintFailureReason, relayOfflineReason } from '../relay-unavailable-reason'
import { useMobileRelayStatus } from '../use-mobile-relay-status'
import { RelayCellLine, relayCellLabel } from './RelayCellLine'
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

function RelayStatusBadge({
  detail,
  mintFailure,
  mintRetrying,
  variant
}: {
  detail: MobileRelayStatusDetail
  mintFailure: MobileRelayMintFailure | null
  mintRetrying: boolean
  variant: 'compactOutline' | 'plain'
}): React.JSX.Element {
  const t = useTranslate()
  if (mintRetrying) {
    return (
      <Badge variant={variant}>
        {t('auto.components.settings.MobilePairingConnectionOptions.retrying', 'Retrying')}
      </Badge>
    )
  }
  if (mintFailure) {
    return (
      <RelayUnavailableBadge variant={variant} reason={relayMintFailureReason(mintFailure, t)} />
    )
  }
  if (detail.status === 'offline') {
    return <RelayUnavailableBadge variant={variant} reason={relayOfflineReason(detail, t)} />
  }
  return <Badge variant={variant}>{relayStatusLabel(detail.status, t)}</Badge>
}

export function MobilePairingConnectionOptions({
  value,
  onChange,
  columns = false,
  relayMintFailure = null,
  relayMintRetrying = false
}: {
  value: MobilePairingConnectionMode
  onChange: (value: MobilePairingConnectionMode) => void
  /** Side by side and frameless under a visible label, for the Orca Mobile page. */
  columns?: boolean
  /** Shows Unavailable on the Relay row (mint failed; no QR). */
  relayMintFailure?: MobileRelayMintFailure | null
  relayMintRetrying?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const authStatus = useAppStoreKey('orcaProfileAuthStatus')
  const relayBlocked = useOrcaTeamFeatureBlocked(ORCA_CLOUD_TEAM_POLICY_FLAGS.mobileRelay)
  const relayStatus = useMobileRelayStatus()
  const labelId = useId()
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

  const relayCell = relayCellLabel(relayStatus.cellUrl)
  const badgeVariant = columns ? 'plain' : 'compactOutline'
  const relayReach =
    columns && signedIn
      ? t(
          'auto.components.settings.MobilePairingConnectionOptions.signedInDescription',
          'Phone can be on cellular or any Wi‑Fi.'
        )
      : t(
          'auto.components.settings.MobilePairingConnectionOptions.anywhereDescription',
          'Phone can be on cellular or any Wi‑Fi. Sign-in required for Relay only.'
        )
  const relayDescription = relayBlocked
    ? t('settings.mobile.teamDisabledRelay', 'Orca Relay is turned off by your team. Use LAN.')
    : relayUnavailable
      ? t(
          'auto.components.settings.MobilePairingConnectionOptions.relayUnavailable',
          'Orca Relay isn’t available in this build. Use LAN.'
        )
      : columns
        ? t(
            'auto.components.settings.MobilePairingConnectionOptions.descriptionWithBeta',
            '{{reach}} Orca Relay is in beta.',
            { reach: relayReach }
          )
        : relayReach
  const groupLabel = t(
    'auto.components.settings.MobilePairingConnectionOptions.pathGroup',
    'How the phone reaches this computer'
  )

  useOrcaProfileAuthStatusRefresh()

  return (
    <div className="flex flex-col gap-3">
      {columns ? (
        <p id={labelId} className="m-0 text-xs font-medium text-foreground">
          {groupLabel}
        </p>
      ) : null}
      <div
        role="radiogroup"
        aria-label={columns ? undefined : groupLabel}
        aria-labelledby={columns ? labelId : undefined}
        onKeyDown={handleArrowKeys}
        className={
          columns
            ? 'grid grid-cols-[repeat(auto-fit,minmax(min(200px,100%),1fr))] gap-x-8 gap-y-4'
            : 'overflow-hidden rounded-md border border-border'
        }
      >
        <MobilePairingPathOption
          selected={value === 'automatic'}
          tabIndex={value === 'automatic' && !relayDisabled ? 0 : -1}
          disabled={relayDisabled}
          plain={columns}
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
              <RelayUnavailableBadge variant={badgeVariant} />
            ) : signedIn && value === 'automatic' ? (
              <RelayStatusBadge
                detail={relayStatus}
                mintFailure={relayMintFailure}
                mintRetrying={relayMintRetrying}
                variant={badgeVariant}
              />
            ) : null
          }
        />
        {needsSignIn ? (
          <MobileRelaySignInPanel
            reconnectRequired={reconnectRequired}
            className={
              columns
                ? 'order-last col-span-full border-0 bg-transparent p-0 [&>:first-child]:min-w-[min(12rem,100%)] [&>button]:h-auto [&>button]:min-h-8 [&>button]:max-w-full [&>button]:whitespace-normal'
                : undefined
            }
          />
        ) : null}
        {signedIn &&
        value === 'automatic' &&
        relayMintFailure === null &&
        relayStatus.clockOffsetMs !== undefined ? (
          <p
            className={cn(
              'text-xs text-destructive',
              columns ? 'order-last col-span-full' : 'border-t border-border/60 px-3 py-2'
            )}
            role="alert"
          >
            {relayClockSkewMessage(relayStatus.clockOffsetMs, t)}
          </p>
        ) : null}
        {!columns && value === 'automatic' && relayCell ? (
          <RelayCellLine cell={relayCell} className="border-t border-border/60 py-2 pl-10 pr-3" />
        ) : null}
        {columns ? null : <div className="border-t border-border" />}
        <MobilePairingPathOption
          selected={value === 'local-only'}
          tabIndex={value === 'local-only' || relayDisabled ? 0 : -1}
          plain={columns}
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
