import { Laptop, Monitor, Server, type LucideIcon } from 'lucide-react-native'
import { Pressable, Text, View } from 'react-native'
import type { Translate } from '../i18n/mobile-i18n'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { statusDotColor } from '../components/feedback/StatusDot'
import type { ConnectionVerdict } from '../transport/connection/connection-health'
import { isComputerOff, verdictLabelBesideName } from '../transport/connection/connection-health'
import { mobileConnectionPathAccessibilityLabel } from '../transport/connection/mobile-connection-path-label'
import { useHostDisplay } from '../host-descriptors/use-host-display'
import type { MobileConnectionPath } from '../transport/connection/stable-logical-rpc-client'
import type { ConnectionState } from '../transport/connection/connection-state'
import type { HostCatalogEntry, HostProfile } from '../host-catalog/host-profile'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import {
  homeHostWorktreeSummary,
  type HostWorktreeInfo
} from '../worktree/catalog/home-worktree-info'
import { homeListStylesSheet as stylesSheet } from './home-list-styles'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { spacing, type } from '../theme/mobile-theme'
import {
  HomeComputerUpdateButton,
  type HomeComputerUpdate
} from './updates/HomeComputerUpdateButton'

const MACHINE_GLYPHS: Record<'laptop' | 'desktop' | 'server', LucideIcon> = {
  laptop: Laptop,
  desktop: Monitor,
  server: Server
}

/** The computer's own glyph (laptop, desktop or server); a desktop when it hasn't said. */
export function MachineGlyph({
  kind,
  ...icon
}: {
  kind: keyof typeof MACHINE_GLYPHS | null
  size: number
  color: string
  strokeWidth?: number
}) {
  const Glyph = kind ? MACHINE_GLYPHS[kind] : Monitor
  return <Glyph {...icon} />
}

const PROBLEM_VERDICTS: ReadonlySet<ConnectionVerdict['kind']> = new Set([
  'warning',
  'unreachable',
  'auth-failed'
])

function worktreeSummaries(info: HostWorktreeInfo | undefined, t: Translate) {
  const visual = homeHostWorktreeSummary(info, t)
  const accessibility =
    info && info.activeCount > 0 && (!info.catalogUnavailable || info.staleCounts)
      ? t(
          'components.hostCard.worktreeAccessibilitySummary',
          '{{summary}}, {{activeCount}} active',
          {
            summary: homeHostWorktreeSummary({ ...info, activeCount: 0 }, t),
            activeCount: info.activeCount
          }
        )
      : visual
  return { visual, accessibility }
}

export function MobileHomeDesktopRow(props: {
  host: HostProfile | HostCatalogEntry
  credentialStatus?: HostCatalogEntry['credentialStatus']
  state: ConnectionState
  verdict: ConnectionVerdict
  /** None where the phone holds no connection. */
  path: MobileConnectionPath | undefined
  // The row owns fresh/stale/unavailable wording so callers cannot hide retained counts again (STA-3123).
  worktreeInfo?: HostWorktreeInfo
  /** Agents on this computer waiting on the user. */
  needsYou: number
  /** Folded away under Not connected: how long ago it was last connected ("3d"), which tells
   *  same-named computers apart. */
  seenAgo?: string
  /** Its Orca update, which takes the right of the row while there is one. */
  update?: HomeComputerUpdate
  onPress: () => void
  /** None when the row has no actions. */
  onLongPress: (() => void) | undefined
}) {
  const styles = useThemedStyles(stylesSheet)
  const ownStyles = useThemedStyles(ownStylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const credentialUnavailable = props.credentialStatus === 'temporarily-unavailable'
  const credentialMissing = props.credentialStatus === 'missing'
  // No Relay is no evidence of an old desktop: current desktops make LAN-only pairings that never gain it.
  // Its why lives in the long-press sheet; the row says it in three words.
  // A Tailscale address keeps its "check Tailscale" hint: it may reach from anywhere.
  const sameNetworkOnly =
    props.verdict.kind === 'unreachable' &&
    !props.verdict.hint &&
    !props.host.relay &&
    !credentialMissing &&
    props.credentialStatus !== 'temporarily-unavailable'
  const connected = props.state === 'connected' && !credentialUnavailable && !credentialMissing
  const statusLabel = credentialMissing
    ? t('components.hostCard.pairingInvalid', 'Pairing invalid')
    : credentialUnavailable
      ? t('components.hostCard.pairingTemporarilyUnavailable', 'Pairing temporarily unavailable')
      : sameNetworkOnly
        ? t('components.hostCard.offlineSameWifiOnly', 'Offline · same Wi-Fi only')
        : verdictLabelBesideName(props.verdict, t)
  const statusVerdict: ConnectionVerdict = credentialMissing
    ? { kind: 'auth-failed', label: statusLabel }
    : credentialUnavailable
      ? { kind: 'warning', label: statusLabel }
      : props.verdict
  const dotColor = statusDotColor(colors, props.state, statusVerdict)
  // The words take the dot's severity, so an amber warning never reads red.
  const statusColor =
    PROBLEM_VERDICTS.has(statusVerdict.kind) &&
    !isComputerOff(statusVerdict) &&
    (props.seenAgo === undefined || credentialMissing)
      ? dotColor
      : colors.textMuted
  const worktreeSummary = worktreeSummaries(props.worktreeInfo, t)
  const display = useHostDisplay(props.host)
  const credentialHint = credentialMissing
    ? t('components.hostCard.tapToPairAgain', 'Tap to pair again')
    : credentialUnavailable
      ? t('components.hostCard.unlockHint', 'Unlock your phone, then tap to retry')
      : null
  // The verdict's own second line (what to check on the desktop); credential copy wins, and a computer
  // that is only off explains itself once opened.
  const verdictDetail =
    props.seenAgo === undefined &&
    credentialHint === null &&
    !isComputerOff(props.verdict) &&
    'detail' in props.verdict
      ? (props.verdict.detail ?? null)
      : null
  // A relayed server whose rows can't be sent in one reply: its agents aren't listed, so say why.
  const tooLarge = (connected ? (props.worktreeInfo?.tooLargeHosts ?? []) : []).map((server) => ({
    key: server.hostId,
    text: t('components.hostCard.serverTooLarge', '{{name}}: too many workspaces to list', {
      name: server.label
    })
  }))
  // Keyed by what each line is about, so two servers sharing a label never collide.
  const details = [
    ...[credentialHint, verdictDetail].flatMap((text) => (text ? [{ key: text, text }] : [])),
    ...tooLarge
  ]
  const active = props.worktreeInfo?.activeCount ?? 0
  // Connected, it says how many of its workspaces are active; otherwise what is wrong.
  const unread = props.worktreeInfo?.catalogUnavailable && !props.worktreeInfo.staleCounts
  const seen = props.seenAgo
    ? t('agents.sections.seenAgo', 'Seen {{ago}} ago', { ago: props.seenAgo })
    : null
  const state = connected
    ? unread
      ? t('home.hostCard.workspaceListUnavailable', 'Workspace list unavailable')
      : active > 0
        ? t('home.hostCard.activeCount', '{{count}} active', { count: active })
        : null
    : seen && !credentialHint
      ? seen
      : statusLabel
  const { update } = props
  const needsYou = connected ? props.needsYou : 0
  const needsYouLabel =
    needsYou > 0
      ? needsYou === 1
        ? t('components.hostCard.needsYou_one', '{{count}} needs you', { count: needsYou })
        : t('components.hostCard.needsYou_other', '{{count}} need you', { count: needsYou })
      : null
  const accessibilityLabel = [
    t('components.hostCard.openHost', 'Open {{title}}', { title: display.title }),
    display.machineLine ?? display.descriptorLine,
    statusLabel,
    seen,
    connected && props.path ? mobileConnectionPathAccessibilityLabel(props.path, t) : null,
    connected ? worktreeSummary.accessibility : null,
    needsYouLabel,
    ...details.map((line) => line.text)
  ]
    .filter(Boolean)
    .join(', ')
  const optionsLabel = t('components.hostCard.hostActions', 'Actions for {{title}}', {
    title: display.title
  })

  const row = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityActions={
        props.onLongPress ? [{ name: 'longpress', label: optionsLabel }] : undefined
      }
      onAccessibilityAction={(event) => {
        if (event.nativeEvent.actionName === 'longpress') {
          props.onLongPress?.()
        }
      }}
      style={({ pressed }) => [
        styles.row,
        update && ownStyles.besideUpdate,
        pressed && styles.rowPressed
      ]}
      onPress={props.onPress}
      onLongPress={props.onLongPress}
      delayLongPress={400}
    >
      <View style={styles.status}>
        <View
          style={[
            styles.statusDot,
            { backgroundColor: update?.away ? colors.statusAmber : dotColor }
          ]}
        />
      </View>
      <View style={[styles.text, ownStyles.text]}>
        {/* One line: the name, then how it is on the right; a problem's hint follows under it. */}
        <View style={ownStyles.line}>
          <Text style={[styles.title, ownStyles.name]} numberOfLines={1}>
            {display.title}
          </Text>
          {state && !update ? (
            <Text style={[ownStyles.state, { color: statusColor }]} numberOfLines={1}>
              {state}
            </Text>
          ) : null}
        </View>
        {(update?.away ? [] : details).map((line) => (
          <Text key={line.key} style={styles.detail} numberOfLines={3}>
            {line.text}
          </Text>
        ))}
      </View>
    </Pressable>
  )
  return update ? (
    <View style={ownStyles.withUpdate}>
      {row}
      <HomeComputerUpdateButton computer={display.title} update={update} />
    </View>
  ) : (
    row
  )
}

const ownStylesSheet = themedStyleSheet(() => ({
  withUpdate: { flexDirection: 'row', alignItems: 'center' },
  besideUpdate: { flex: 1, minWidth: 0 },
  line: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 24 },
  text: { paddingBottom: 11, paddingRight: spacing.lg },
  name: { flexShrink: 1, fontWeight: '400' },
  state: { ...type.rowSubtitle, marginLeft: 'auto', flexShrink: 0, maxWidth: '55%' }
}))
