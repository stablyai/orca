import { useRef, type RefObject } from 'react'
import type { HostInstance } from 'react-native'
import { Plus } from 'lucide-react-native'
import { summarizeBotPreview } from '../../../src/shared/bots/bot-collapsed-preview'
import type { BotsListEndLine, Section } from '../worktree/workspace-list/workspace-list-types'
import { Spinner } from '../ui/components/Progress'
import { Text } from '../ui/components/Text'
import { Icon } from '../ui/icon'
import { MotionSurface, Pressable, View } from '../ui/primitives'
import { pressFillStyle } from '../ui/press'
import { useUiColors } from '../ui/theme/use-ui-colors'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { SectionHeader } from '../components/list/ListGroup'
import { AgentSpinner } from '../agents/presentation/AgentSpinner'
import { useSharedNow } from '../hooks/use-now'
import { MobileBotNeedsYouCount } from './MobileBotRowBadges'
import { mobileBotRowNeedsYou } from './mobile-bot-row-line'

/** The Bots section's header: the same header as a project's, with "+" before its chevron. */
export function MobileBotsSectionHeader({
  section,
  collapsed: savedCollapsed,
  pending,
  onToggle,
  onNew
}: {
  section: Section
  collapsed: boolean
  pending: boolean
  onToggle: () => void
  /** Gets the "+" so a menu can drop from it. */
  onNew: ((anchor: RefObject<HostInstance | null>) => void) | null
}) {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const now = useSharedNow(30_000)
  const addRef = useRef<HostInstance | null>(null)
  const facts = section.botPreview ?? []
  const count = section.count ?? facts.length
  const canCollapse = count > 0
  const collapsed = canCollapse && savedCollapsed
  const preview = summarizeBotPreview(facts)
  // Folded, the rows' own Needs you counts add up here; else whether any works. Unfolded, the rows say it.
  const needsYou = facts.reduce(
    (sum, bot) => sum + mobileBotRowNeedsYou(bot.needs.line, bot.needs.agents, now),
    0
  )
  const mark = !collapsed ? null : needsYou > 0 ? (
    <MobileBotNeedsYouCount count={needsYou} />
  ) : preview.working > 0 ? (
    <AgentSpinner status="working" />
  ) : null
  const trailing =
    pending || mark ? (
      <>
        {pending ? <Spinner /> : null}
        {mark}
      </>
    ) : undefined
  // Outside the header's toggle, so VoiceOver reaches it as its own button.
  const action = onNew ? (
    <Pressable
      ref={addRef}
      onPress={() => onNew(addRef)}
      accessibilityRole="button"
      accessibilityLabel={t('bots.new.title', 'New bot')}
      // A 44 pt target around the 18 pt header line, pulled in so the "+" sits 12 pt from the chevron.
      className="-mx-2 -my-[13px] size-11"
    >
      {({ pressed }) => (
        <MotionSurface
          className="size-11 items-center justify-center rounded-full"
          style={pressFillStyle(pressed, colors.fillPressed)}
        >
          <Icon icon={Plus} size={16} color={colors.mutedForeground} />
        </MotionSurface>
      )}
    </Pressable>
  ) : undefined
  return (
    <SectionHeader
      title={t('bots.section.title', 'Bots')}
      count={count > 0 ? count : undefined}
      trailing={trailing}
      action={action}
      accessibilityLabel={t(
        'bots.section.summary',
        '{{title}}, {{total}} bots, {{attention}} need you, {{unread}} unread, {{working}} working',
        {
          title: section.title,
          total: preview.total,
          attention: needsYou,
          unread: preview.unread,
          working: preview.working
        }
      )}
      // A list with no bot has nothing to fold.
      expanded={canCollapse ? !collapsed : undefined}
      onToggle={canCollapse ? onToggle : undefined}
    />
  )
}

/** Quiet lines after the last bot: no bots yet, or a computer whose bots can't list. */
export function MobileBotsListEnd({
  lines,
  underRows
}: {
  lines: readonly BotsListEndLine[]
  /** Under bot rows, the lines start where their names do; else where the header's title does. */
  underRows: boolean
}) {
  return (
    <View className="gap-3 py-2 pr-4" style={{ paddingLeft: underRows ? BOT_ROW_TEXT_INSET : 16 }}>
      {lines.map((line) => (
        <Text key={line.key} variant="footnote" tone="muted">
          {line.text}
        </Text>
      ))}
    </View>
  )
}

/** "Show {n} more" after a long Bots list's first bots, which lists the rest. */
export function MobileBotsShowMore({ hidden, onPress }: { hidden: number; onPress: () => void }) {
  const colors = useUiColors()
  const t = useMobileTranslation()
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={t('bots.list.showMoreBots', 'Show {{count}} more bots', {
        count: hidden,
        defaultValue_one: 'Show {{count}} more bot'
      })}
    >
      {({ pressed }) => (
        // A quiet row under the bots: its words start where their names do, and it presses like a row.
        <MotionSurface
          className="min-h-11 justify-center pr-4"
          style={[{ paddingLeft: BOT_ROW_TEXT_INSET }, pressFillStyle(pressed, colors.fillPressed)]}
        >
          <Text variant="footnote" tone="muted">
            {t('bots.list.showMore', 'Show {{count}} more', { count: hidden })}
          </Text>
        </MotionSurface>
      )}
    </Pressable>
  )
}

// Where a bot row's name starts: its padding, Paper's 40 pt list leading and its gap.
const BOT_ROW_TEXT_INSET = 68
