// An item's PRs and issues as the phone shows them where its question is read: chips under its Needs you
// row and on its question card, and the refs in Activity's linked lines. A tap opens the browser.
import { Text, View, type StyleProp, type ViewStyle } from 'react-native'
import type { BotItemLinkView } from '../../../../src/shared/bots/bot-items'
import {
  BOT_ITEM_WORK_LINKS_SHOWN,
  botItemLinkedRef,
  botItemWorkLinks
} from '../../../../src/shared/bots/bot-item-work-links'
import { FilterChip } from '../../components/nav-bar/FilterChip'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { openExternalLink } from '../../platform/external-links/external-link'
import { spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { gitHubStateLine, gitHubStateWord, MobileBotItemGitHubIcon } from './MobileBotItemLinkRow'
import { styles as activityStyles } from './mobile-bot-item-activity-styles'

export function MobileBotItemWorkLinks({
  links,
  style
}: {
  links: readonly BotItemLinkView[]
  style?: StyleProp<ViewStyle>
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const rows = botItemWorkLinks(links)
  if (rows.length === 0) {
    return null
  }
  const rest = rows.length - BOT_ITEM_WORK_LINKS_SHOWN
  return (
    <View style={[styles.chips, style]}>
      {rows.slice(0, BOT_ITEM_WORK_LINKS_SHOWN).map((row) => {
        return (
          <FilterChip
            key={row.key}
            variant="answer"
            leading={<MobileBotItemGitHubIcon row={row} />}
            // A long repo name gives way, never its number or state.
            label={row.repo}
            labelEnd={`#${row.number}${row.state ? ` · ${gitHubStateWord(row, t)}` : ''}`}
            accessibilityRole="link"
            accessibilityLabel={[row.title, gitHubStateLine(row, t)].filter(Boolean).join(', ')}
            onPress={() => openExternalLink(row.url)}
          />
        )
      })}
      {/* The item page's Links section lists them all. */}
      {rest > 0 ? <Text style={styles.rest}>+{rest}</Text> : null}
    </View>
  )
}

// Where a linked event's refs go in its translated sentence.
const LINKS_SLOT = '\u0000'

/** "<actor> linked owner/repo#n (Open), …": each web ref opens on tap. */
export function MobileBotItemLinkedLine({
  by,
  links,
  itemLinks
}: {
  by: string
  /** The event's stored `kind:ref` words. */
  links: readonly string[]
  itemLinks: readonly BotItemLinkView[]
}) {
  const styles = useThemedStyles(activityStyles)
  const t = useMobileTranslation()
  const rows = botItemWorkLinks(itemLinks)
  const [before = '', after = ''] = t('bots.items.activity.linked', 'linked {{links}}', {
    links: LINKS_SLOT
  }).split(LINKS_SLOT)
  return (
    <Text style={styles.line}>
      <Text style={styles.actor}>{by}</Text> {before}
      {links.map((link, index) => {
        const { text, url, row } = botItemLinkedRef(link, rows)
        return (
          // A ref is linked once per event, so its words key it.
          <Text key={link}>
            {index > 0 ? ', ' : null}
            {url ? (
              <Text
                style={styles.link}
                accessibilityRole="link"
                onPress={() => openExternalLink(url)}
              >
                {text}
              </Text>
            ) : (
              text
            )}
            {row?.state ? ` (${gitHubStateWord(row, t)})` : null}
          </Text>
        )
      })}
      {after}
    </Text>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  chips: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: spacing.sm },
  rest: { ...type.meta, color: colors.textMuted }
}))
