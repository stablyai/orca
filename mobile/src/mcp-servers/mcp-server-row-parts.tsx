// Small pieces every MCP server screen draws: a server's mark, a label-over-value row for a command,
// its arguments and its secrets, and the notes under a group.
import { use, type ReactNode } from 'react'
import { StyleSheet } from 'react-native'
import { Globe, Lock, SquareTerminal } from 'lucide-react-native'
import { composioLogoUrl } from '../../../src/shared/composio/composio-apps'
import { MobileConnectorLogo } from '../bots/MobileConnectorSourceIcon'
import { ListRowSeparatorContext, type ListRowLeading } from '../ui/components/ListRow'
import { Text } from '../ui/components/Text'
import { Icon } from '../ui/icon'
import { cn, Image, View } from '../ui/primitives'
import { useUiColors } from '../ui/theme/use-ui-colors'
import type { PhoneMcpServer } from './mcp-server-operations'
import { mcpCatalogEntryOf } from './mcp-server-words'

const LOGO = 20

/** A catalog app's logo, as Add lists it; any other server by what it is. */
export function McpServerMark({
  server
}: {
  server: Pick<PhoneMcpServer, 'name' | 'detail' | 'transport'>
}) {
  const colors = useUiColors()
  const app = mcpCatalogEntryOf(server)
  if (app) {
    return <McpAppLogo slug={app.id} />
  }
  return (
    <Icon
      icon={server.transport === 'command' ? SquareTerminal : Globe}
      size={20}
      color={colors.mutedForeground}
    />
  )
}

export function McpAppLogo({ slug }: { slug: string }) {
  // Orca's own marks follow the theme; Composio's GitHub logo is black on the dark page.
  if (slug === 'github' || slug === 'linear') {
    return <MobileConnectorLogo source={slug} size={LOGO} />
  }
  return <Image source={{ uri: composioLogoUrl(slug) }} className="size-5 rounded-sm" />
}

/** A row's leading mark in a 24 slot, so logos and icons line their titles up. */
export function mcpLeading(node: ReactNode): Extract<ListRowLeading, { kind: 'custom' }> {
  return {
    kind: 'custom',
    width: 24,
    node: <View className="size-6 items-center justify-center">{node}</View>
  }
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
  const colors = useUiColors()
  const separator = use(ListRowSeparatorContext)
  return (
    <View
      className="gap-0.5 px-4 py-3"
      accessible
      accessibilityLabel={`${label}, ${secret ? '' : value}`}
    >
      <Text variant="footnote" tone="muted" numberOfLines={1}>
        {label}
      </Text>
      <View className="flex-row items-center gap-2">
        <Text variant="mono" className="shrink" selectable={!secret}>
          {secret ? '••••••••••••' : value}
        </Text>
        {secret ? <Icon icon={Lock} size={16} color={colors.mutedForeground} /> : null}
      </View>
      {separator ? (
        <View
          pointerEvents="none"
          className="absolute right-0 bottom-0 left-4 bg-separator"
          style={{ height: StyleSheet.hairlineWidth }}
        />
      ) : null}
    </View>
  )
}

/** A note lined up with a group's header; an error reads in danger and is announced. */
export function McpNote({
  children,
  error = false,
  className
}: {
  children: ReactNode
  error?: boolean
  className?: string
}) {
  return (
    <Text
      variant="footnote"
      tone={error ? 'danger' : 'muted'}
      accessibilityRole={error ? 'alert' : undefined}
      // Android announces newly shown text only through a live region.
      accessibilityLiveRegion={error ? 'polite' : undefined}
      className={cn('px-8', className)}
    >
      {children}
    </Text>
  )
}
