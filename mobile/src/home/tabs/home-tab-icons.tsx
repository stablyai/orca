// Bottom tab bar glyphs only: outline when idle, solid when active. Row avatars keep their own icons.
import Svg, { Circle, Ellipse, Path } from 'react-native-svg'
import { Bell, Files, ListTodo, Network, Zap, type LucideIcon } from 'lucide-react-native'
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

function SessionsIcon({ size, color, active }: HomeTabIconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      {active ? (
        <Path
          fill={color}
          d="M4.848 2.771A49.144 49.144 0 0 1 12 2.25c2.43 0 4.817.178 7.152.52 1.978.292 3.348 2.024 3.348 3.97v6.02c0 1.946-1.37 3.678-3.348 3.97a48.901 48.901 0 0 1-3.476.383.39.39 0 0 0-.297.17l-2.755 4.133a.75.75 0 0 1-1.248 0l-2.755-4.133a.39.39 0 0 0-.297-.17 48.9 48.9 0 0 1-3.476-.384c-1.978-.29-3.348-2.024-3.348-3.97V6.741c0-1.946 1.37-3.68 3.348-3.97Z"
        />
      ) : (
        <Path
          {...OUTLINE}
          stroke={color}
          d="M2.25 12.76c0 1.6 1.123 2.994 2.707 3.227 1.068.157 2.148.279 3.238.364.466.037.893.281 1.153.671L12 21l2.652-3.978c.26-.39.687-.634 1.153-.67 1.09-.086 2.17-.208 3.238-.365 1.584-.233 2.707-1.626 2.707-3.228V6.741c0-1.602-1.123-2.995-2.707-3.228A48.394 48.394 0 0 0 12 3c-2.392 0-4.744.175-7.043.513C3.373 3.746 2.25 5.14 2.25 6.741v6.018Z"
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

// Desktop Fleet's lucide glyph; a heavier stroke marks it active, as lucide has no solid face.
function FleetIcon({ size, color, active }: HomeTabIconProps) {
  return <Network size={size} color={color} strokeWidth={active ? 2.25 : 1.5} />
}

export const HOME_TAB_ICONS: Record<HomeBarItemId, (props: HomeTabIconProps) => React.JSX.Element> =
  {
    feed: FeedIcon,
    bots: BotsIcon,
    agents: SessionsIcon,
    fleet: FleetIcon,
    usage: UsageIcon,
    activity: lucideTabIcon(Bell),
    automations: lucideTabIcon(Zap),
    tasks: lucideTabIcon(ListTodo),
    artifacts: lucideTabIcon(Files)
  }
