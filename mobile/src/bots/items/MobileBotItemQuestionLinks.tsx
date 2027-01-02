import { useMemo } from 'react'
import { Pressable, Text, View } from 'react-native'
import { Link2 } from 'lucide-react-native'
import { botItemLinkRows } from '#shared/bots/items/bot-item-link-rows'
import type { BotItemLinkView } from '#shared/bots/items/bot-items'
import { extractTerminalHttpLinks } from '#shared/terminal/links/terminal-http-url-extraction'
import { LIST_ROW_PADDING } from '../../components/list/ListGroup'
import { canOpenExternalLink, openExternalLink } from '../../platform/external-links/external-link'
import { pressedStyle, radii, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'

const LINK_LIMIT = 2

/** Prefer the ask's own links, then fill any space from the item's Links section. */
function questionLinks(text: string, links: readonly BotItemLinkView[]): URL[] {
  const urls = new Map<string, URL>()
  function add(raw: string): void {
    let url: URL
    try {
      url = new URL(raw)
    } catch {
      return
    }
    if (
      (url.protocol === 'https:' || url.protocol === 'http:') &&
      !url.username &&
      !url.password &&
      canOpenExternalLink(url.href)
    ) {
      urls.set(url.href, url)
    }
  }
  for (const { url } of extractTerminalHttpLinks(text)) {
    add(url)
    if (urls.size === LINK_LIMIT) {
      return [...urls.values()]
    }
  }
  if (!links.length) {
    return [...urls.values()]
  }
  for (const row of botItemLinkRows(links)) {
    if (row.kind === 'web' || row.kind === 'github') {
      add(row.url)
      if (urls.size === LINK_LIMIT) {
        break
      }
    }
  }
  return [...urls.values()]
}

export function MobileBotItemQuestionLinks({
  text = '',
  links
}: {
  text?: string
  links: readonly BotItemLinkView[]
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const urls = useMemo(() => questionLinks(text, links), [text, links])
  if (!urls.length) {
    return null
  }
  return (
    <View style={styles.links}>
      {urls.map(({ href, host, pathname }) => {
        const label = pathname === '/' ? host : host + pathname
        return (
          <Pressable
            key={href}
            accessibilityRole="link"
            accessibilityLabel={label}
            onPress={() => void openExternalLink(href)}
            style={({ pressed }) => [styles.link, pressed && pressedStyle]}
          >
            <View>
              <Link2 size={16} color={colors.textSecondary} />
            </View>
            <Text numberOfLines={1} style={styles.label}>
              {label}
            </Text>
          </Pressable>
        )
      })}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  links: {
    alignItems: 'flex-start',
    paddingHorizontal: LIST_ROW_PADDING,
    paddingBottom: spacing.sm,
    gap: spacing.xs
  },
  link: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minHeight: 44,
    maxWidth: '100%',
    paddingHorizontal: spacing.md,
    borderRadius: radii.button,
    backgroundColor: colors.translucentFill
  },
  label: { ...type.buttonCompact, flexShrink: 1, color: colors.textPrimary }
}))
