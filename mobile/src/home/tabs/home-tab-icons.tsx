// Bottom tab bar glyphs: outline only, as Paper's tab bar draws them; a selected tab draws them at stroke 2.
import Svg, { Ellipse, Path } from 'react-native-svg'
import { ICON_STROKE } from '../../ui/icon'
import type { UiIcon } from '../../ui/icon'
import type { HomeTabId } from './home-tabs'

type TabIconProps = { size?: number; color?: string; strokeWidth?: number }

const OUTLINE = { fill: 'none', strokeLinecap: 'round', strokeLinejoin: 'round' } as const

// The bot face and usage gauge are drawn on a 256 grid.
const GRID_256 = 256 / 24

function FeedIcon({ size, color, strokeWidth = ICON_STROKE }: TabIconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Path
        {...OUTLINE}
        stroke={color}
        strokeWidth={strokeWidth}
        d="M3.75 12h16.5m-16.5 3.75h16.5M3.75 19.5h16.5M5.625 4.5h12.75a1.875 1.875 0 0 1 0 3.75H5.625a1.875 1.875 0 0 1 0-3.75Z"
      />
    </Svg>
  )
}

function BotsIcon({ size, color, strokeWidth = ICON_STROKE }: TabIconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 256 256">
      <Path
        d="M40 128a88 88 0 1 0 176 0a88 88 0 1 0-176 0Z"
        fill="none"
        stroke={color}
        strokeWidth={strokeWidth * GRID_256}
      />
      <Ellipse cx={94} cy={122} rx={11} ry={15} fill={color} />
      <Ellipse cx={162} cy={122} rx={11} ry={15} fill={color} />
    </Svg>
  )
}

function AgentsIcon({ size, color, strokeWidth = ICON_STROKE }: TabIconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Path
        {...OUTLINE}
        stroke={color}
        strokeWidth={strokeWidth}
        d="m6.75 7.5 3 2.25-3 2.25m4.5 0h3m-9 8.25h13.5A2.25 2.25 0 0 0 21 18V6a2.25 2.25 0 0 0-2.25-2.25H5.25A2.25 2.25 0 0 0 3 6v12a2.25 2.25 0 0 0 2.25 2.25Z"
      />
    </Svg>
  )
}

// The gauge is a filled outline at the 1.5 weight; a heavier stroke thickens its edges to match.
function UsageIcon({ size, color, strokeWidth = ICON_STROKE }: TabIconProps) {
  const extra = Math.max(0, strokeWidth - ICON_STROKE) * GRID_256
  return (
    <Svg width={size} height={size} viewBox="0 0 256 256">
      <Path
        fill={color}
        stroke={extra > 0 ? color : undefined}
        strokeWidth={extra}
        strokeLinejoin="round"
        d="M207.06,72.67A111.24,111.24,0,0,0,128,40h-.4C66.07,40.21,16,91,16,153.13V176a16,16,0,0,0,16,16H224a16,16,0,0,0,16-16V152A111.25,111.25,0,0,0,207.06,72.67ZM224,176H119.71l54.76-75.3a8,8,0,0,0-12.94-9.42L99.92,176H32V153.13c0-3.08.15-6.12.43-9.13H56a8,8,0,0,0,0-16H35.27c10.32-38.86,44-68.24,84.73-71.66V80a8,8,0,0,0,16,0V56.33A96.14,96.14,0,0,1,221,128H200a8,8,0,0,0,0,16h23.67c.21,2.65.33,5.31.33,8Z"
      />
    </Svg>
  )
}

function AutomationsIcon({ size, color, strokeWidth = ICON_STROKE }: TabIconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Path
        {...OUTLINE}
        stroke={color}
        strokeWidth={strokeWidth}
        d="m3.75 13.5 10.5-11.25L12 10.5h8.25L9.75 21.75 12 13.5H3.75Z"
      />
    </Svg>
  )
}

export const HOME_TAB_ICONS: Record<HomeTabId, UiIcon> = {
  feed: FeedIcon,
  bots: BotsIcon,
  agents: AgentsIcon,
  usage: UsageIcon,
  automations: AutomationsIcon
}
