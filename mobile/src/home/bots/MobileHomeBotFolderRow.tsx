import type { LucideIcon } from 'lucide-react-native'
import {
  Bell,
  BookOpen,
  Bookmark,
  Brain,
  CalendarDays,
  Camera,
  ChartColumn,
  ChevronDown,
  ClipboardList,
  Clock,
  Cloud,
  CodeXml,
  Coffee,
  Compass,
  Contact,
  Dumbbell,
  Film,
  Flag,
  Flame,
  FlaskConical,
  Gamepad2,
  Gift,
  GraduationCap,
  Headphones,
  Heart,
  HeartPulse,
  House,
  KeyRound,
  Landmark,
  Languages,
  Layers,
  Leaf,
  Lightbulb,
  Lock,
  Mail,
  MapPin,
  MapPinned,
  Megaphone,
  MessagesSquare,
  Mic,
  Moon,
  Mountain,
  Music,
  Network,
  Newspaper,
  NotebookPen,
  PenTool,
  Plane,
  Puzzle,
  Radio,
  Search,
  Settings2,
  Shield,
  ShoppingBag,
  ShoppingCart,
  Star,
  Sun,
  Target,
  Telescope,
  Terminal,
  TrendingUp,
  Trophy,
  Truck,
  Users,
  Wallet,
  Workflow,
  Zap
} from 'lucide-react-native'
import { createElement, memo } from 'react'
import { Pressable, Text, View } from 'react-native'
import { DisclosureChevron } from '../../components/list/DisclosureChevron'
import { MobileRepoIcon, REPO_LUCIDE_ICONS } from '../../components/icons/MobileRepoIcon'
import type { Translate } from '../../i18n/mobile-i18n'
import { spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { areStructurallyEqual } from '../../worktree/catalog/structural-equality'
import { HomeBotNeedsYouBadge, needsYouLabel } from './HomeBotNeedsYouBadge'
import type { HomeBotFolder } from './home-bot-folders'
import { BOT_LANE } from '../../bots/avatars/BotFace'
import { FOLDER_ROW_PADDING } from './MobileHomeBotListRow'
import { pinPlaceLabel, pinRowProps, type PinnableProps } from './use-home-bot-pins'

/** Desktop's folder icons, by the name it stores; project icons cover the rest. */
const FOLDER_ICONS: Record<string, LucideIcon> = {
  Megaphone,
  Telescope,
  Settings: Settings2,
  Flask: FlaskConical,
  Code: CodeXml,
  Heart,
  Star,
  Book: BookOpen,
  Chart: ChartColumn,
  Lightbulb,
  Music,
  Camera,
  Coffee,
  Shield,
  Compass,
  Brain,
  Terminal,
  Cloud,
  House,
  Puzzle,
  CalendarDays,
  Clock,
  Mail,
  MessagesSquare,
  Users,
  Contact,
  ClipboardList,
  Target,
  Flag,
  Bookmark,
  GraduationCap,
  Newspaper,
  NotebookPen,
  ShoppingCart,
  Wallet,
  Landmark,
  TrendingUp,
  Plane,
  MapPin,
  Sun,
  Moon,
  Headphones,
  Film,
  Gamepad2,
  Gift,
  Leaf,
  Mountain,
  Flame,
  Zap,
  KeyRound,
  Lock,
  HeartPulse,
  Dumbbell,
  Languages,
  Search,
  Network,
  Workflow,
  MapPinned,
  PenTool,
  Mic,
  Radio,
  Bell,
  Truck,
  ShoppingBag,
  Trophy
}

function folderGlyph(name: string): LucideIcon {
  const icons = Object.hasOwn(FOLDER_ICONS, name) ? FOLDER_ICONS : REPO_LUCIDE_ICONS
  return Object.hasOwn(icons, name) ? icons[name] : Layers
}

/**
 * A desktop's folder in the Bots list, on the bot rows' own columns: its icon where their pictures are,
 * its name and "3 bots" where theirs are, and what waits on you at the same edge.
 */
function HomeBotFolderRowComponent(props: {
  id: string
  name: string
  icon?: HomeBotFolder['icon']
  color?: HomeBotFolder['color']
  folded: boolean
  /** What waits on the owner across its bots. */
  waiting: number
  /** One of its bots finished something unread, while they're out of sight. */
  unread: boolean
  hasGroup: boolean
  /** Every bot it holds. */
  size: number
  pinKey: string
  place: PinnableProps['place']
  onPin: PinnableProps['onPin']
  t: Translate
  onFoldChange: (id: string, folded: boolean) => void
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const { size: count, waiting, unread, folded, t, icon, color } = props
  const mark = icon && icon.type !== 'lucide' ? icon : null
  const line = props.hasGroup
    ? t('bots.import.folderItems', '{{count}} items', {
        count,
        defaultValue_one: '{{count}} item'
      })
    : t('bots.groups.memberCount', '{{count}} bots', {
        count,
        defaultValue_one: '{{count}} bot'
      })
  return (
    <Pressable
      {...pinRowProps(props.pinKey, props, t)}
      onPress={() => props.onFoldChange(props.id, !folded)}
      accessibilityRole="button"
      accessibilityState={{ expanded: !folded }}
      accessibilityLabel={[
        props.name,
        line,
        waiting > 0 && needsYouLabel(waiting, t),
        unread && t('bots.chats.unread', 'Unread')
      ]
        .concat(pinPlaceLabel(props.place, t) ?? [])
        .filter(Boolean)
        .join(', ')}
      style={({ pressed }) => [styles.row, pressed && styles.pressed]}
    >
      <View style={styles.lane}>
        <View style={[styles.tile, color && !mark && { backgroundColor: `${color}26` }]}>
          {mark ? (
            <MobileRepoIcon repoIcon={mark} size={mark.type === 'emoji' ? 18 : 32} color={color} />
          ) : (
            createElement(folderGlyph(icon?.type === 'lucide' ? icon.name : 'Layers'), {
              size: 16,
              color: color ?? colors.textMuted
            })
          )}
        </View>
      </View>
      <View style={styles.text}>
        <View style={styles.titleLine}>
          <Text numberOfLines={1} style={[styles.title, unread && styles.strong]}>
            {props.name}
          </Text>
          <DisclosureChevron expanded={!folded} collapsedDeg={-90} expandedDeg={0}>
            <ChevronDown size={16} color={colors.textMuted} strokeWidth={2.25} />
          </DisclosureChevron>
        </View>
        <Text numberOfLines={1} style={styles.sub}>
          {line}
        </Text>
      </View>
      {waiting > 0 ? <HomeBotNeedsYouBadge count={waiting} /> : null}
    </Pressable>
  )
}

export const MobileHomeBotFolderRow = memo(HomeBotFolderRowComponent, areStructurallyEqual)

const stylesSheet = themedStyleSheet((colors) => ({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: FOLDER_ROW_PADDING,
    paddingVertical: spacing.sm,
    minHeight: 62
  },
  pressed: { backgroundColor: colors.translucentFill },
  lane: { width: BOT_LANE, alignItems: 'center' },
  tile: {
    width: 32,
    height: 32,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: `${colors.textPrimary}0f`
  },
  text: { flex: 1, minWidth: 0 },
  titleLine: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  title: { ...type.rowTitle, flexShrink: 1, fontWeight: '400', color: colors.textPrimary },
  strong: { fontWeight: '500' },
  sub: { ...type.rowSubtitle, marginTop: spacing.xxs, color: colors.textMuted }
}))
