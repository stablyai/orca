// Cards' read-only components on the phone: text with simple Markdown, icons, data: images,
// metrics, key-value lists and tables.

import { Fragment, createElement } from 'react'
import { Image, ScrollView, Text, View } from 'react-native'
import Svg, { Path } from 'react-native-svg'
import { ArrowDown, ArrowRight, ArrowUp } from 'lucide-react-native'
import { isOrcaUiObject } from '../../../../../src/shared/native-chat/cards/orca-ui-data-model'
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
import type { MobileNativeChatCardNodeProps } from './mobile-native-chat-card-render'
import { mobileNativeChatCardIcon } from './mobile-native-chat-card-icons'

const INLINE =
  /(\*\*[^*]+\*\*|\*[^*\s][^*]*\*|_[^_\s][^_]*_|`[^`]+`|\[[^\]]+\]\(https?:\/\/[^)\s]+\))/g

function InlineMarkdown({ text }: { text: string }): React.JSX.Element {
  const styles = useThemedStyles(cardStyles)
  return (
    <>
      {text.split(INLINE).map((part, index) => {
        if (index % 2 === 0) {
          return <Fragment key={index}>{part}</Fragment>
        }
        if (part.startsWith('**')) {
          return (
            <Text key={index} style={{ fontWeight: '700' }}>
              {part.slice(2, -2)}
            </Text>
          )
        }
        if (part.startsWith('`')) {
          return (
            <Text key={index} style={styles.issueLine}>
              {part.slice(1, -1)}
            </Text>
          )
        }
        if (part.startsWith('[')) {
          const label = part.slice(1, part.indexOf(']('))
          const href = part.slice(part.indexOf('](') + 2, -1)
          return (
            <Text
              key={index}
              accessibilityRole="link"
              style={{ textDecorationLine: 'underline' }}
              onPress={() => openExternalLink(href)}
            >
              {label}
            </Text>
          )
        }
        return (
          <Text key={index} style={{ fontStyle: 'italic' }}>
            {part.slice(1, -1)}
          </Text>
        )
      })}
    </>
  )
}

export function MobileNativeChatCardText({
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

export function MobileNativeChatCardIcon({
  component,
  scope
}: MobileNativeChatCardNodeProps): React.JSX.Element | null {
  const colors = useMobileColors()
  const name =
    isOrcaUiObject(component.name) && '@path' in component.name
      ? resolveOrcaUiValue(component.name, scope)
      : component.name
  if (isOrcaUiObject(name) && name.svgPath !== undefined) {
    return (
      <Svg width={18} height={18} viewBox="0 0 24 24" accessibilityElementsHidden>
        <Path d={resolveOrcaUiString(name.svgPath, scope)} fill={colors.textPrimary} />
      </Svg>
    )
  }
  const icon = typeof name === 'string' ? mobileNativeChatCardIcon(name) : null
  return icon ? createElement(icon, { size: 18, color: colors.textPrimary }) : null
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

export function MobileNativeChatCardImage({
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

export function MobileNativeChatCardMetric({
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
  const delta = component.delta === undefined ? '' : resolveOrcaUiString(component.delta, scope)
  const caption =
    component.caption === undefined ? '' : resolveOrcaUiString(component.caption, scope)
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
              ? createElement(TrendIcon, {
                  size: 12,
                  color: tone,
                  accessibilityLabel: trendLabel
                })
              : null}
            <Text style={[styles.metricDelta, { color: tone }]}>{delta}</Text>
          </View>
        ) : null}
      </View>
      {caption ? <Text style={styles.caption}>{caption}</Text> : null}
    </View>
  )
}

export function MobileNativeChatCardKeyValue({
  component,
  scope
}: MobileNativeChatCardNodeProps): React.JSX.Element {
  const styles = useThemedStyles(cardStyles)
  const items = resolveOrcaUiValue(component.items, scope)
  const rows = Array.isArray(items) ? items.filter(isOrcaUiObject) : []
  return (
    <View style={{ gap: 4 }}>
      {rows.map((row, index) => (
        <View key={index} style={{ flexDirection: 'row', gap: 12 }}>
          <Text style={[styles.label, { minWidth: 96 }]}>
            {resolveOrcaUiString(row.label, scope)}
          </Text>
          <Text selectable style={[styles.text, { flex: 1 }]}>
            {orcaUiText(resolveOrcaUiValue(row.value, scope))}
          </Text>
        </View>
      ))}
    </View>
  )
}

export function MobileNativeChatCardTable({
  component,
  scope
}: MobileNativeChatCardNodeProps): React.JSX.Element {
  const styles = useThemedStyles(cardStyles)
  const columns = (Array.isArray(component.columns) ? component.columns : []).filter(isOrcaUiObject)
  const value = resolveOrcaUiValue(component.rows, scope)
  const rows = (Array.isArray(value) ? value : []).filter(isOrcaUiObject).slice(0, 200)
  const caption =
    component.caption === undefined ? '' : resolveOrcaUiString(component.caption, scope)
  const align = (column: Record<string, unknown>) => ({
    textAlign: column.align === 'end' ? ('right' as const) : ('left' as const)
  })
  return (
    <View style={{ gap: 4 }}>
      {caption ? <Text style={styles.caption}>{caption}</Text> : null}
      <ScrollView horizontal showsHorizontalScrollIndicator={false}>
        <View accessibilityRole="grid">
          <View style={styles.tableRow}>
            {columns.map((column) => (
              <Text
                key={String(column.key)}
                style={[styles.tableCell, styles.tableHead, align(column)]}
              >
                {resolveOrcaUiString(column.label, scope)}
              </Text>
            ))}
          </View>
          {rows.map((row, index) => (
            <View key={index} style={styles.tableRow}>
              {columns.map((column) => (
                <Text key={String(column.key)} selectable style={[styles.tableCell, align(column)]}>
                  {orcaUiText(row[String(column.key)])}
                </Text>
              ))}
            </View>
          ))}
        </View>
      </ScrollView>
    </View>
  )
}
