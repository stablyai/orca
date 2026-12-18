// Bottom tab bar glyphs only: outline when idle, solid when active. Row avatars keep their own icons.
import Svg, { Circle, Ellipse, Path } from 'react-native-svg'
import { Bell, Files, ListTodo, Zap, type LucideIcon } from 'lucide-react-native'
import type { HomeBarItemId } from './home-tabs'

export type HomeTabIconProps = { size: number; color: string; active: boolean }

const OUTLINE = {
  fill: 'none',
  strokeWidth: 1.5,
  strokeLinecap: 'round',
  strokeLinejoin: 'round'
} as const

const TRAY =
  'M2.25 13.838V18a2.25 2.25 0 0 0 2.25 2.25h15A2.25 2.25 0 0 0 21.75 18v-4.162c0-.224-.034-.447-.1-.661L19.24 5.338a2.25 2.25 0 0 0-2.15-1.588H6.911a2.25 2.25 0 0 0-2.15 1.588L2.35 13.177a2.25 2.25 0 0 0-.1.661Z'
const TRAY_NOTCH =
  'M2.25 13.5h3.86a2.25 2.25 0 0 1 2.012 1.244l.256.512a2.25 2.25 0 0 0 2.013 1.244h3.218a2.25 2.25 0 0 0 2.013-1.244l.256-.512a2.25 2.25 0 0 1 2.013-1.244h3.859'

// Why solid only below the notch: a fully filled tray reads as a blob at 24 pt.
function FeedIcon({ size, color, active }: HomeTabIconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      {active ? (
        <Path
          fill={color}
          d={`${TRAY_NOTCH}V18a2.25 2.25 0 0 1-2.25 2.25h-15A2.25 2.25 0 0 1 2.25 18Z`}
        />
      ) : (
        <Path {...OUTLINE} stroke={color} d={TRAY_NOTCH} />
      )}
      <Path {...OUTLINE} stroke={color} d={TRAY} />
    </Svg>
  )
}

// Why one evenodd path for the solid face: the eyes cut out without a mask id per instance.
const BOT_FACE = 'M40 128a88 88 0 1 0 176 0a88 88 0 1 0-176 0Z'
const BOT_EYES =
  'M83 122a11 15 0 1 0 22 0a11 15 0 1 0-22 0ZM151 122a11 15 0 1 0 22 0a11 15 0 1 0-22 0Z'

function BotsIcon({ size, color, active }: HomeTabIconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 256 256">
      {active ? (
        <Path fill={color} fillRule="evenodd" d={BOT_FACE + BOT_EYES} />
      ) : (
        <>
          <Path d={BOT_FACE} fill="none" stroke={color} strokeWidth={16} />
          <Ellipse cx={94} cy={122} rx={11} ry={15} fill={color} />
          <Ellipse cx={162} cy={122} rx={11} ry={15} fill={color} />
        </>
      )}
    </Svg>
  )
}

function AgentsIcon({ size, color, active }: HomeTabIconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      {active ? (
        <Path
          fill={color}
          fillRule="evenodd"
          clipRule="evenodd"
          d="M2.25 6a3 3 0 0 1 3-3h13.5a3 3 0 0 1 3 3v12a3 3 0 0 1-3 3H5.25a3 3 0 0 1-3-3V6Zm3.97.97a.75.75 0 0 1 1.06 0l2.25 2.25a.75.75 0 0 1 0 1.06l-2.25 2.25a.75.75 0 0 1-1.06-1.06l1.72-1.72-1.72-1.72a.75.75 0 0 1 0-1.06Zm4.28 4.28a.75.75 0 0 0 0 1.5h3a.75.75 0 0 0 0-1.5h-3Z"
        />
      ) : (
        <Path
          {...OUTLINE}
          stroke={color}
          d="m6.75 7.5 3 2.25-3 2.25m4.5 0h3m-9 8.25h13.5A2.25 2.25 0 0 0 21 18V6a2.25 2.25 0 0 0-2.25-2.25H5.25A2.25 2.25 0 0 0 3 6v12a2.25 2.25 0 0 0 2.25 2.25Z"
        />
      )}
    </Svg>
  )
}

const GAUGE_ARC = 'M4.206 18.75A9 9 0 1 1 19.794 18.75'
const GAUGE_NEEDLE = 'M12 14.25L16.066 10.184'
const GAUGE_NEEDLE_CUTOUT =
  'M12.718 12.118L15.359 9.477A1 1 0 0 1 16.773 10.891L14.132 13.532A2.25 2.25 0 1 1 12.718 12.118Z'

function UsageIcon({ size, color, active }: HomeTabIconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      {active ? (
        <>
          <Path fill={color} fillRule="evenodd" d={`${GAUGE_ARC}Z${GAUGE_NEEDLE_CUTOUT}`} />
          <Path {...OUTLINE} stroke={color} d={`${GAUGE_ARC}Z`} />
        </>
      ) : (
        <>
          <Path {...OUTLINE} stroke={color} d={GAUGE_ARC + GAUGE_NEEDLE} />
          <Circle cx={12} cy={14.25} r={1.5} fill={color} />
        </>
      )}
    </Svg>
  )
}

/** The Bots tab's glyph, for rows that start or name a bot. */
export function HomeBotIcon({ size, color }: { size: number; color: string }) {
  return <BotsIcon size={size} color={color} active={false} />
}

function lucideTabIcon(Icon: LucideIcon) {
  return function LucideTabIcon({ size, color, active }: HomeTabIconProps) {
    return <Icon size={size} color={color} strokeWidth={1.5} fill={active ? color : 'none'} />
  }
}

// Three bare dots; they grow a touch when active, standing in for the other glyphs' solid state.
const dots = (r: number) =>
  [5, 12, 19]
    .map((x) => `M${x - r} 12a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0-${2 * r} 0Z`)
    .join('')
const DOTS_IDLE = dots(1.75)
const DOTS_ACTIVE = dots(2.125)

export function MoreIcon({ size, color, active }: HomeTabIconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Path fill={color} d={active ? DOTS_ACTIVE : DOTS_IDLE} />
    </Svg>
  )
}

export const HOME_TAB_ICONS: Record<HomeBarItemId, (props: HomeTabIconProps) => React.JSX.Element> =
  {
    feed: FeedIcon,
    bots: BotsIcon,
    agents: AgentsIcon,
    usage: UsageIcon,
    activity: lucideTabIcon(Bell),
    automations: lucideTabIcon(Zap),
    tasks: lucideTabIcon(ListTodo),
    artifacts: lucideTabIcon(Files)
  }
