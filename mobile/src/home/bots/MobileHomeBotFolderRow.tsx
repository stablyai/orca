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
import {
  AgentSpinnerActiveContext,
  useAgentSpinnerActive
} from '../../agents/presentation/agent-spinner-visibility'
import { DisclosureChevron } from '../../components/list/DisclosureChevron'
import { REDUCED_MOTION_FADE_MS } from '../../components/motion/content-resize-motion'
import { cssTransition, MotionView } from '../../components/motion/css-transition'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { MobileRepoIcon, REPO_LUCIDE_ICONS } from '../../components/icons/MobileRepoIcon'
import type { Translate } from '../../i18n/mobile-i18n'
import { MobileBotAvatar } from '../../bots/avatars/MobileBotAvatar'
import { spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { areStructurallyEqual } from '../../worktree/catalog/structural-equality'
import { LineageRail } from '../list-style/LineageRail'
import {
  HOME_FOLDER_FACES,
  type HomeBotFolder,
  type HomeBotFolderSummary
} from './home-bot-folders'
import { BOT_LANE } from '../../bots/avatars/BotFace'
import { BOT_RAIL_CENTER } from './MobileHomeBotListRow'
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

// The line and the faces trade places on the fade Presence gives the folder's bots (200 ms, in-out
// quad): the box's own curve is front-loaded, so on it the faces popped in.
const SWAP = cssTransition(['opacity', 'transform'], REDUCED_MOTION_FADE_MS, [0.45, 0, 0.55, 1])
const FACES_FROM_SCALE = 0.9
const FACE = 20
// Below the 32 pt tile, centred in a 62 pt row, with a small gap.
const RAIL_TOP = 31 + 16 + 4

/**
 * A desktop's folder in the Bots list, among the bots by its newest member's time: its icon, its
 * name, "3 bots" below, and a trailing disclosure chevron. Open, its bots hang off a thin line
 * under it; closed, their faces sit on the second line.
 */
function HomeBotFolderRowComponent(
  props: HomeBotFolderSummary & {
    id: string
    name: string
    icon?: HomeBotFolder['icon']
    color?: HomeBotFolder['color']
    folded: boolean
    /** Every bot it holds; `count` is how many are listed inside it. */
    size: number
    pinKey: string
    place: PinnableProps['place']
    onPin: PinnableProps['onPin']
    t: Translate
    onFoldChange: (id: string, folded: boolean) => void
  }
) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const { size: count, unread, folded, t, icon, color } = props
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
  const reduceMotion = useReduceMotion()
  const active = useAgentSpinnerActive()
  return (
    <View style={styles.cell}>
      <MotionView
        pointerEvents="none"
        style={[styles.rail, SWAP, { opacity: folded || props.count === 0 ? 0 : 1 }]}
      >
        <LineageRail depth={1} fades={false} top={RAIL_TOP} center={BOT_RAIL_CENTER} />
      </MotionView>
      <Pressable
        {...pinRowProps(props.pinKey, props, t)}
        onPress={() => props.onFoldChange(props.id, !folded)}
        accessibilityRole="button"
        accessibilityState={{ expanded: !folded }}
        accessibilityLabel={[props.name, line, unread && t('bots.chats.unread', 'Unread')]
          .concat(pinPlaceLabel(props.place, t) ?? [])
          .filter(Boolean)
          .join(', ')}
        style={({ pressed }) => [styles.row, pressed && styles.pressed]}
      >
        <View style={styles.lane}>
          <View style={[styles.tile, color && !mark && { backgroundColor: `${color}26` }]}>
            {mark ? (
              <MobileRepoIcon
                repoIcon={mark}
                size={mark.type === 'emoji' ? 18 : 32}
                color={color}
              />
            ) : (
              createElement(folderGlyph(icon?.type === 'lucide' ? icon.name : 'Layers'), {
                size: 16,
                color: color ?? colors.textMuted
              })
            )}
          </View>
        </View>
        <View style={styles.text}>
          <Text numberOfLines={1} style={[styles.title, unread && styles.strong]}>
            {props.name}
          </Text>
          <View style={styles.subLine}>
            <Text numberOfLines={1} style={styles.sub}>
              {line}
            </Text>
            <View style={styles.fill} />
            <MotionView
              style={[
                SWAP,
                {
                  opacity: folded ? 1 : 0,
                  transform: [{ scale: folded || reduceMotion ? 1 : FACES_FROM_SCALE }]
                }
              ]}
            >
              <AgentSpinnerActiveContext value={active && folded}>
                <FolderFaces count={props.count} shown={props.faces} />
              </AgentSpinnerActiveContext>
            </MotionView>
          </View>
        </View>
        <View
          style={styles.chevron}
          pointerEvents="none"
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          <DisclosureChevron expanded={!folded} collapsedDeg={-90} expandedDeg={0}>
            <ChevronDown size={16} color={colors.textSecondary} strokeWidth={2.25} />
          </DisclosureChevron>
        </View>
      </Pressable>
    </View>
  )
}

export const MobileHomeBotFolderRow = memo(HomeBotFolderRowComponent, areStructurallyEqual)

/** A closed folder's members, newest first, overlapping like the rooms' faces. */
function FolderFacesComponent({
  shown,
  count
}: {
  shown: HomeBotFolderSummary['faces']
  count: number
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  return (
    <View style={styles.faces} accessibilityElementsHidden importantForAccessibility="no">
      {shown.map(({ key, avatar }, at) => (
        <View key={key} style={[styles.face, at > 0 && styles.faceStacked]}>
          <MobileBotAvatar avatar={avatar} size={FACE} circular />
        </View>
      ))}
      {count > HOME_FOLDER_FACES ? (
        <Text style={[styles.more, { color: colors.textMuted }]}>+{count - HOME_FOLDER_FACES}</Text>
      ) : null}
    </View>
  )
}

const FolderFaces = memo(FolderFacesComponent, areStructurallyEqual)

const stylesSheet = themedStyleSheet((colors) => ({
  cell: { backgroundColor: colors.groupedPage },
  rail: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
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
  title: { ...type.rowTitle, fontWeight: '400', color: colors.textPrimary },
  strong: { fontWeight: '500' },
  subLine: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: spacing.xxs },
  sub: { ...type.rowSubtitle, flexShrink: 1, color: colors.textMuted },
  fill: { flex: 1 },
  chevron: { flexShrink: 0 },
  // Taller than the line by a hair; pulled in so the row keeps a bot row's height.
  faces: { flexDirection: 'row', alignItems: 'center', flexShrink: 0, marginVertical: -3 },
  // Ringed in the page, so each face reads as cut out of the one under it.
  face: { borderRadius: FACE, borderWidth: 1.5, borderColor: colors.groupedPage },
  faceStacked: { marginLeft: -6 },
  more: { ...type.meta, marginLeft: 4 }
}))
