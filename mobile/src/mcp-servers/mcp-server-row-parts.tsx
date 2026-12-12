// Small pieces every MCP server screen draws: a server's mark, the tray's status dot, and a
// label-over-value row for a command, its arguments and its secrets.
import { Image, Text, View } from 'react-native'
import Svg, { Path } from 'react-native-svg'
import { Globe, Lock, SquareTerminal } from 'lucide-react-native'
import type { BotToolDetails } from '../../../src/shared/bot-tools'
import { composioLogoUrl } from '../../../src/shared/composio/composio-apps'
import { ISKRA_PATH, ISKRA_VIEW_BOX } from '../../../src/shared/mcp-servers/iskra-logo'
import { MobileConnectorLogo } from '../bots/MobileConnectorSourceIcon'
import { LIST_ROW_PADDING } from '../components/list/ListGroup'
import type { Translate } from '../i18n/mobile-i18n'
import { radii, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import type { PhoneMcpServer } from './mcp-server-operations'
import { mcpCatalogEntryOf } from './mcp-server-words'

const LOGO = 20

/** A catalog app's logo, as Add lists it; any other server by what it is. */
export function McpServerMark({
  server
}: {
  server: Pick<PhoneMcpServer, 'name' | 'detail' | 'transport'>
}) {
  const colors = useMobileColors()
  const app = mcpCatalogEntryOf(server)
  if (app) {
    return <McpAppLogo slug={app.id} />
  }
  const Icon = server.transport === 'command' ? SquareTerminal : Globe
  return <Icon size={18} color={colors.textSecondary} />
}

export function McpAppLogo({ slug }: { slug: string }) {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  if (slug === 'iskra') {
    return (
      <Svg width={LOGO} height={LOGO} viewBox={ISKRA_VIEW_BOX}>
        <Path d={ISKRA_PATH} fill={colors.textPrimary} />
      </Svg>
    )
  }
  // Orca's own marks follow the theme; Composio's GitHub logo is black on the dark page.
  if (slug === 'github' || slug === 'linear') {
    return <MobileConnectorLogo source={slug} size={LOGO} />
  }
  return <Image source={{ uri: composioLogoUrl(slug) }} style={styles.logo} />
}

/** The tray's 7 pt status dot before a line: amber needs the user, red is a failure. */
export function McpStatusDot({ tone }: { tone: 'amber' | 'red' }) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  return (
    <View
      style={[
        styles.dot,
        { backgroundColor: tone === 'red' ? colors.statusRed : colors.statusAmber }
      ]}
    />
  )
}

/** A detail as the mocks draw it: a small label, then the value in the code face. */
export function McpDetailRow({
  label,
  value,
  secret = false
}: {
  label: string
  value: string
  /** A saved secret: dots and a lock, never the value. */
  secret?: boolean
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  return (
    <View style={styles.detail} accessible accessibilityLabel={`${label}, ${secret ? '' : value}`}>
      <Text style={styles.label} numberOfLines={1}>
        {label}
      </Text>
      <View style={styles.valueLine}>
        <Text style={styles.value} selectable={!secret}>
          {secret ? '••••••••••••' : value}
        </Text>
        {secret ? <Lock size={13} color={colors.textSecondary} /> : null}
      </View>
    </View>
  )
}

/** How a server Orca doesn't sign in to runs: its command or address, with secrets as names only. */
export function mcpDetailRows(details: BotToolDetails, t: Translate) {
  const { server } = details
  if ('url' in server) {
    return [
      <McpDetailRow key="url" label={t('mcpServers.url', 'URL')} value={server.url} />,
      ...server.headers.map((header) => (
        <McpDetailRow key={`h:${header.key}`} label={header.key} value="" secret />
      ))
    ]
  }
  return [
    <McpDetailRow
      key="command"
      label={t('mcpServers.command', 'Command')}
      value={server.command}
    />,
    ...(server.args.length > 0
      ? [
          <McpDetailRow
            key="args"
            label={t('mcpServers.arguments', 'Arguments')}
            value={server.args.join(' ')}
          />
        ]
      : []),
    ...server.env.map((env) => (
      <McpDetailRow key={`e:${env.key}`} label={env.key} value="" secret />
    ))
  ]
}

const stylesSheet = themedStyleSheet((colors) => ({
  logo: { width: LOGO, height: LOGO, borderRadius: radii.mark },
  // On the subtitle's first line, not the middle of a wrapped one.
  dot: { width: 7, height: 7, borderRadius: 3.5, alignSelf: 'flex-start', marginTop: 4.5 },
  detail: {
    paddingHorizontal: LIST_ROW_PADDING,
    paddingVertical: 10,
    gap: 2
  },
  label: { fontSize: 12.5, color: colors.textSecondary },
  valueLine: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  value: {
    flexShrink: 1,
    fontFamily: typography.monoFamily,
    fontSize: 13,
    lineHeight: 19,
    color: colors.textPrimary
  }
}))
