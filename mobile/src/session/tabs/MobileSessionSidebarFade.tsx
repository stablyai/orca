import { View } from '../../ui/primitives'
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg'
import { useSidebarGround } from './MobileSessionSidebarRow'

/** Rows scroll out under the New tab pill through a fade to the sidebar's ground, as BottomSearchBar's do. */
export function SidebarFade({ height }: { height: number }) {
  const ground = useSidebarGround()
  return (
    <View pointerEvents="none" className="absolute right-0 bottom-0 left-0" style={{ height }}>
      <Svg width="100%" height="100%">
        <Defs>
          <LinearGradient id="sidebar-fade" x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0" stopColor={ground} stopOpacity={0} />
            <Stop offset="0.7" stopColor={ground} stopOpacity={1} />
          </LinearGradient>
        </Defs>
        <Rect width="100%" height="100%" fill="url(#sidebar-fade)" />
      </Svg>
    </View>
  )
}
