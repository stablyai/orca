import { Pressable, Text } from 'react-native'
import { Container, Cpu, Laptop, Network, Server, SquareTerminal } from 'lucide-react-native'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useRouteHandoff } from '../navigation/route-handoff'
import { pressedStyle } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { useMobileHostRunLocation } from './use-mobile-host-run-location'
import type {
  HostRunLocation,
  HostRunLocationKind
} from '../../../src/shared/execution-host/host-run-location'
import type { HostTrustTier } from '../../../src/shared/orchestration/hosts/host-registry-contract'
import { fleetTrustChoice } from '../../../src/shared/orchestration/fleet-dashboard/fleet-dashboard-text'

type Translate = ReturnType<typeof useMobileTranslation>

const KIND_ICONS: Record<HostRunLocationKind, typeof Laptop> = {
  local: Laptop,
  coordinator: Network,
  paired: Server,
  vm: Cpu,
  pod: Container,
  ssh: SquareTerminal
}

function kindLabel(kind: HostRunLocationKind, t: Translate): string {
  switch (kind) {
    case 'local':
      return t('hostRunLocation.kind.local', 'This computer')
    case 'coordinator':
      return t('hostRunLocation.kind.coordinator', 'Coordinator')
    case 'paired':
      return t('hostRunLocation.kind.paired', 'Paired host')
    case 'vm':
      return t('hostRunLocation.kind.vm', 'Virtual machine')
    case 'pod':
      return t('hostRunLocation.kind.pod', 'Ephemeral pod')
    case 'ssh':
      return t('hostRunLocation.kind.ssh', 'SSH host')
  }
}

function trustLabel(trust: HostTrustTier, t: Translate): string {
  return fleetTrustChoice(t, trust).label
}

function describe(location: HostRunLocation, t: Translate): string {
  return [
    t('hostRunLocation.runsOn', 'Runs on {{name}}', { name: location.name }),
    t('hostRunLocation.kindLine', 'Kind: {{kind}}', { kind: kindLabel(location.kind, t) }),
    location.pool ? t('hostRunLocation.poolLine', 'Pool: {{pool}}', { pool: location.pool }) : null,
    location.trust
      ? t('hostRunLocation.signInLine', 'Agents sign in with: {{trust}}', {
          trust: trustLabel(location.trust, t)
        })
      : null
  ]
    .filter(Boolean)
    .join('. ')
}

/** The session header's host chip: where the open terminal or chat runs; a tap opens the host's Fleet. */
export function MobileHostRunChip({ hostId }: { hostId: string }): React.JSX.Element | null {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const router = useRouteHandoff()
  const location = useMobileHostRunLocation(hostId)
  if (!location) {
    return null
  }
  const Icon = KIND_ICONS[location.kind]
  const coordinator = location.kind === 'coordinator'
  return (
    <Pressable
      style={({ pressed }) => [styles.chip, !coordinator && styles.remote, pressed && pressedStyle]}
      onPress={() => router.push(`/h/${encodeURIComponent(hostId)}/fleet?tab=hosts`)}
      accessibilityRole="button"
      accessibilityLabel={describe(location, t)}
      accessibilityHint={t('hostRunLocation.openInFleetHint', 'Shows it in Fleet')}
      hitSlop={6}
    >
      <Icon size={11} color={colors.textSecondary} />
      <Text style={styles.text} numberOfLines={1}>
        {location.name}
      </Text>
    </Pressable>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    flexShrink: 1,
    minWidth: 0,
    maxWidth: 140,
    paddingHorizontal: 5,
    borderRadius: 4
  },
  remote: { borderWidth: 1, borderColor: colors.borderSubtle },
  text: { flexShrink: 1, minWidth: 0, color: colors.textSecondary, fontSize: 11 }
}))
