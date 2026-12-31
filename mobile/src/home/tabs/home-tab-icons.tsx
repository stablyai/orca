// Bottom tab bar glyphs only: outline when idle, solid when active. Row avatars keep their own icons.
import Chat01Icon from '@hugeicons/core-free-icons/Chat01Icon'
import CheckListIcon from '@hugeicons/core-free-icons/CheckListIcon'
import DashboardSpeed01Icon from '@hugeicons/core-free-icons/DashboardSpeed01Icon'
import Files01Icon from '@hugeicons/core-free-icons/Files01Icon'
import Folder02Icon from '@hugeicons/core-free-icons/Folder02Icon'
import InboxIcon from '@hugeicons/core-free-icons/InboxIcon'
import MoreHorizontalIcon from '@hugeicons/core-free-icons/MoreHorizontalIcon'
import Notification02Icon from '@hugeicons/core-free-icons/Notification02Icon'
import ZapIcon from '@hugeicons/core-free-icons/ZapIcon'
import type { IconSvgObject } from '@hugeicons/core-free-icons/types'
import { Network } from 'lucide-react-native'
import Svg, { Path } from 'react-native-svg'
import { BOT_EYES_PATH, BOT_FACE_PATH } from '../../../../src/shared/bots/avatars/bot-face-glyph'
import type { HomeBarItemId } from './home-tabs'
import {
  BELL_SOLID,
  FILES_SOLID,
  FOLDER_SOLID,
  GAUGE_SOLID,
  INBOX_SOLID,
  ZAP_SOLID
} from './home-tab-solid-shapes'
import { CHAT_SOLID } from './threads-solid-shape'

export type HomeTabIconProps = { size: number; color: string; active: boolean }

const STROKE = 1.75
/** For a glyph with nothing to fill. */
const HEAVY_STROKE = 2.5

function tabIcon(icon: IconSvgObject, solid?: string) {
  // One path for the whole glyph: every part shares one stroke.
  const outline = icon.map(([, attrs]) => attrs.d).join('')
  return function TabIcon({ size, color, active }: HomeTabIconProps) {
    return (
      <Svg width={size} height={size} viewBox="0 0 24 24">
        {active && solid !== undefined ? (
          <Path d={solid} fill={color} fillRule="evenodd" />
        ) : (
          <Path
            d={outline}
            fill="none"
            stroke={color}
            strokeWidth={active ? HEAVY_STROKE : STROKE}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        )}
      </Svg>
    )
  }
}

// The app's own bot mark. The bar draws it slightly smaller than its 24 grid, to weigh the same as the glyphs beside it.
const BOTS_VIEW_BOX = '-1.33333 -1.33333 26.66667 26.66667'
const BOTS_STROKE = 1.94444

function BotsIcon({ size, color, active }: HomeTabIconProps) {
  return (
    <Svg width={size} height={size} viewBox={BOTS_VIEW_BOX}>
      {active ? (
        // One evenodd path, so the eyes cut out without a mask id per instance.
        <Path fill={color} fillRule="evenodd" d={BOT_FACE_PATH + BOT_EYES_PATH} />
      ) : (
        <>
          <Path d={BOT_FACE_PATH} fill="none" stroke={color} strokeWidth={BOTS_STROKE} />
          <Path d={BOT_EYES_PATH} fill={color} />
        </>
      )}
    </Svg>
  )
}

export const MoreIcon = tabIcon(MoreHorizontalIcon)

// Desktop Fleet's lucide glyph; a heavier stroke marks it active, as lucide has no solid face.
function FleetIcon({ size, color, active }: HomeTabIconProps) {
  return <Network size={size} color={color} strokeWidth={active ? 2.25 : 1.5} />
}

export const HOME_TAB_ICONS: Record<HomeBarItemId, (props: HomeTabIconProps) => React.JSX.Element> =
  {
    feed: tabIcon(InboxIcon, INBOX_SOLID),
    bots: BotsIcon,
    agents: tabIcon(Chat01Icon, CHAT_SOLID),
    fleet: FleetIcon,
    workspaces: tabIcon(Folder02Icon, FOLDER_SOLID),
    usage: tabIcon(DashboardSpeed01Icon, GAUGE_SOLID),
    activity: tabIcon(Notification02Icon, BELL_SOLID),
    automations: tabIcon(ZapIcon, ZAP_SOLID),
    tasks: tabIcon(CheckListIcon),
    artifacts: tabIcon(Files01Icon, FILES_SOLID)
  }
