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
import { createElement } from 'react'
import { Pressable, Text, View } from 'react-native'
import { botsOfflineWord } from '../../bots/host-bot-listing'
import { MobileRepoIcon, REPO_LUCIDE_ICONS } from '../../components/icons/MobileRepoIcon'
import { CountBadge } from '../../components/feedback/CountBadge'
import { DisclosureChevron } from '../../components/list/DisclosureChevron'
import type { Translate } from '../../i18n/mobile-i18n'
import { spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import type { HomeBotFolder } from './home-bot-folders'
import type { HomeBotRow } from './home-bot-rows'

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

/** A desktop's folder, as tall as its bots' rows; closed, it counts what waits inside. */
export function MobileHomeBotFolderRow(props: {
  name: string
  icon?: HomeBotFolder['icon']
  color?: HomeBotFolder['color']
  rows: readonly HomeBotRow[]
  waiting: number
  /** Its desktop, when another folder has the same name. */
  hostLabel?: string
  folded: boolean
  t: Translate
  fontScale: number
  onToggle: () => void
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const { rows, folded, hostLabel, t, fontScale, icon, color } = props
  const mark = icon && icon.type !== 'lucide' ? icon : null
  const count = rows.length
  const waiting = folded ? props.waiting : 0
  const unread = folded && rows.some((row) => row.unread)
  const line =
    folded && rows.every((row) => row.offline)
      ? botsOfflineWord(t)
      : rows.some((row) => row.kind === 'group')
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
      onPress={props.onToggle}
      accessibilityRole="button"
      accessibilityState={{ expanded: !folded }}
      accessibilityLabel={[
        props.name,
        hostLabel,
        line,
        waiting > 0 &&
          t('bots.panel.needYou', '{{count}} need you', {
            count: waiting,
            defaultValue_one: '{{count}} needs you'
          }),
        unread && t('bots.chats.unread', 'Unread')
      ]
        .filter(Boolean)
        .join(', ')}
      style={({ pressed }) => [styles.row, pressed && styles.pressed]}
    >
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
      <View style={styles.main}>
        <View style={styles.titleRow}>
          <Text numberOfLines={1} style={[styles.title, unread && styles.unread]}>
            {props.name}
          </Text>
          {waiting > 0 ? <CountBadge count={waiting} /> : null}
        </View>
        {hostLabel ? (
          // Reversed and wrapping, so the size drops to a clipped line before the computer's name shortens.
          <View style={[styles.place, { height: type.rowSubtitle.lineHeight * fontScale }]}>
            <Text numberOfLines={1} style={styles.host}>
              {hostLabel}
            </Text>
            <Text style={styles.line}>{`${line} ·`}</Text>
          </View>
        ) : (
          <Text numberOfLines={1} style={styles.line}>
            {line}
          </Text>
        )}
      </View>
      <DisclosureChevron expanded={!folded} collapsedDeg={-90} expandedDeg={0}>
        <ChevronDown size={15} color={colors.textMuted} strokeWidth={2.2} />
      </DisclosureChevron>
    </Pressable>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: 64,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm
  },
  pressed: { backgroundColor: colors.translucentFill },
  tile: {
    width: 32,
    height: 32,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: `${colors.textPrimary}0f`
  },
  main: { flex: 1, minWidth: 0, gap: spacing.xxs },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  title: { ...type.rowTitle, flexShrink: 1, fontWeight: '500', color: colors.textPrimary },
  unread: { fontWeight: '600' },
  place: {
    flexDirection: 'row-reverse',
    flexWrap: 'wrap',
    justifyContent: 'flex-end',
    columnGap: spacing.xs,
    overflow: 'hidden'
  },
  host: { ...type.rowSubtitle, maxWidth: '100%', color: colors.textSecondary },
  line: { ...type.rowSubtitle, color: colors.textSecondary }
}))
