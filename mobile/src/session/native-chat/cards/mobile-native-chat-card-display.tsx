// Cards' read-only components on the phone: text with simple Markdown, icons, data: images,
// metrics, key-value lists and tables.

import { Fragment, createElement } from 'react'
import { Image, ScrollView, Text, View } from 'react-native'
import Svg, { Path } from 'react-native-svg'
import { ArrowDown, ArrowRight, ArrowUp } from 'lucide-react-native'
import {
  orcaUiIcon,
  orcaUiInlineMarkdown,
  orcaUiKeyValues,
  orcaUiTable
} from '../../../../../src/shared/native-chat/cards/orca-ui-component-view'
import { isOrcaUiSafeImageUrl } from '../../../../../src/shared/native-chat/cards/orca-ui-surface'
import {
  orcaUiText,
  resolveOrcaUiString,
  resolveOrcaUiValue
} from '../../../../../src/shared/native-chat/cards/orca-ui-resolve'
import { useThemedStyles } from '../../../theme/themed-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { openExternalLink } from '../../../platform/external-links/external-link'
import { cardStyles } from './mobile-native-chat-card-styles'
import type { MobileNativeChatCardNodeProps } from './mobile-native-chat-cards-context'
import { mobileNativeChatCardIcon } from './mobile-native-chat-card-icons'

const PART_STYLE = {
  strong: { fontWeight: '700' },
  em: { fontStyle: 'italic' },
  link: { textDecorationLine: 'underline' }
} as const

function InlineMarkdown({ text }: { text: string }): React.JSX.Element {
  const styles = useThemedStyles(cardStyles)
  return (
    <>
      {orcaUiInlineMarkdown(text).map((part, index) =>
        part.kind === 'text' ? (
          <Fragment key={index}>{part.text}</Fragment>
        ) : (
          <Text
            // oxlint-disable-next-line react-doctor/no-array-index-as-key -- Parts are positional pieces of one string and never reorder.
            key={index}
            style={part.kind === 'code' ? styles.issueLine : PART_STYLE[part.kind]}
            accessibilityRole={part.kind === 'link' ? 'link' : undefined}
            onPress={part.kind === 'link' ? () => openExternalLink(part.href) : undefined}
          >
            {part.text}
          </Text>
        )
      )}
    </>
  )
}

function MobileNativeChatCardText({
  component,
  scope
}: MobileNativeChatCardNodeProps): React.JSX.Element {
  const styles = useThemedStyles(cardStyles)
  return (
    <Text selectable style={component.variant === 'caption' ? styles.caption : styles.text}>
      <InlineMarkdown text={resolveOrcaUiString(component.text, scope)} />
    </Text>
  )
}

function MobileNativeChatCardIcon({
  component,
  scope
}: MobileNativeChatCardNodeProps): React.JSX.Element | null {
  const colors = useMobileColors()
  const icon = orcaUiIcon(component, scope)
  if (icon && 'svgPath' in icon) {
    return (
      <Svg width={18} height={18} viewBox="0 0 24 24" accessibilityElementsHidden>
        <Path d={icon.svgPath} fill={colors.textPrimary} />
      </Svg>
    )
  }
  const lucide = icon ? mobileNativeChatCardIcon(icon.name) : null
  return lucide ? createElement(lucide, { size: 18, color: colors.textPrimary }) : null
}

const IMAGE_SIZE: Record<
  string,
  { width?: number | '100%'; height: number; borderRadius?: number }
> = {
  icon: { width: 24, height: 24 },
  avatar: { width: 40, height: 40, borderRadius: 20 },
  smallFeature: { width: '100%', height: 96 },
  mediumFeature: { width: '100%', height: 192 },
  largeFeature: { width: '100%', height: 280 },
  header: { width: '100%', height: 160 }
}
const IMAGE_FIT: Record<string, 'contain' | 'cover' | 'stretch' | 'center'> = {
  contain: 'contain',
  cover: 'cover',
  fill: 'stretch',
  none: 'center',
  scaleDown: 'contain'
}

function MobileNativeChatCardImage({
  component,
  scope
}: MobileNativeChatCardNodeProps): React.JSX.Element {
  const styles = useThemedStyles(cardStyles)
  const t = useMobileTranslation()
  const url = resolveOrcaUiString(component.url, scope)
  if (!isOrcaUiSafeImageUrl(url)) {
    return (
      <Text style={styles.caption}>
        {t(
          'nativeChat.cards.remoteImageBlocked',
          'Image not shown: cards show only images embedded in the card'
        )}
      </Text>
    )
  }
  return (
    <Image
      source={{ uri: url }}
      accessibilityLabel={resolveOrcaUiString(component.description, scope)}
      resizeMode={IMAGE_FIT[String(component.fit)] ?? 'contain'}
      style={[styles.image, IMAGE_SIZE[String(component.variant)] ?? IMAGE_SIZE.mediumFeature]}
    />
  )
}

function MobileNativeChatCardMetric({
  component,
  scope
}: MobileNativeChatCardNodeProps): React.JSX.Element {
  const styles = useThemedStyles(cardStyles)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const trend = component.trend
  const trendLabel =
    trend === 'up'
      ? t('nativeChat.cards.trendUp', 'Up')
      : trend === 'down'
        ? t('nativeChat.cards.trendDown', 'Down')
        : t('nativeChat.cards.trendFlat', 'Flat')
  const tone =
    trend === 'up' ? colors.statusGreen : trend === 'down' ? colors.statusRed : colors.textMuted
  const TrendIcon =
    trend === 'up' ? ArrowUp : trend === 'down' ? ArrowDown : trend === 'flat' ? ArrowRight : null
  const delta = resolveOrcaUiString(component.delta, scope)
  const caption = resolveOrcaUiString(component.caption, scope)
  return (
    <View style={{ minWidth: 96, gap: 2 }}>
      <Text style={styles.label}>{resolveOrcaUiString(component.label, scope)}</Text>
      <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 6 }}>
        <Text style={styles.metricValue}>
          {orcaUiText(resolveOrcaUiValue(component.value, scope))}
        </Text>
        {delta || TrendIcon ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 2 }}>
            {TrendIcon
              ? createElement(TrendIcon, { size: 12, color: tone, accessibilityLabel: trendLabel })
              : null}
            <Text style={[styles.metricDelta, { color: tone }]}>{delta}</Text>
          </View>
        ) : null}
      </View>
      {caption ? <Text style={styles.caption}>{caption}</Text> : null}
    </View>
  )
}

function MobileNativeChatCardKeyValue({
  component,
  scope
}: MobileNativeChatCardNodeProps): React.JSX.Element {
  const styles = useThemedStyles(cardStyles)
  return (
    <View style={{ gap: 4 }}>
      {orcaUiKeyValues(component, scope).map((row, index) => (
        // oxlint-disable-next-line react-doctor/no-array-index-as-key -- Rows are positional data and labels can repeat.
        <View key={index} style={{ flexDirection: 'row', gap: 12 }}>
          <Text style={[styles.label, { minWidth: 96 }]}>{row.label}</Text>
          <Text selectable style={[styles.text, { flex: 1 }]}>
            {row.value}
          </Text>
        </View>
      ))}
    </View>
  )
}

function MobileNativeChatCardTable({
  component,
  scope
}: MobileNativeChatCardNodeProps): React.JSX.Element {
  const styles = useThemedStyles(cardStyles)
  const { caption, columns, rows } = orcaUiTable(component, scope)
  const align = (column: number) => ({ textAlign: columns[column].end ? 'right' : 'left' }) as const
  return (
    <View style={{ gap: 4 }}>
      {caption ? <Text style={styles.caption}>{caption}</Text> : null}
      <ScrollView horizontal showsHorizontalScrollIndicator={false}>
        <View accessibilityRole="grid">
          <View style={styles.tableRow}>
            {columns.map((column, index) => (
              <Text key={column.key} style={[styles.tableCell, styles.tableHead, align(index)]}>
                {column.label}
              </Text>
            ))}
          </View>
          {rows.map((cells, index) => (
            // oxlint-disable-next-line react-doctor/no-array-index-as-key -- Table rows are positional data with no id of their own.
            <View key={index} style={styles.tableRow}>
              {cells.map((cell, column) => (
                <Text
                  key={columns[column].key}
                  selectable
                  style={[styles.tableCell, align(column)]}
                >
                  {cell}
                </Text>
              ))}
            </View>
          ))}
        </View>
      </ScrollView>
    </View>
  )
}

export const MOBILE_NATIVE_CHAT_CARD_DISPLAY = {
  Text: MobileNativeChatCardText,
  Icon: MobileNativeChatCardIcon,
  Image: MobileNativeChatCardImage,
  Metric: MobileNativeChatCardMetric,
  KeyValue: MobileNativeChatCardKeyValue,
  Table: MobileNativeChatCardTable
}
