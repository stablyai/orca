import Svg, { Path } from 'react-native-svg'
import { CHAT_SOLID } from '../../home/tabs/threads-solid-shape'

/** Home's Threads mark, without the rest of Home's icons. */
export const ThreadsIcon = ({ color = '' }: { color?: string }) => (
  <Svg width={26} height={26} viewBox="0 0 24 24">
    <Path d={CHAT_SOLID} fill={color} fillRule="evenodd" />
  </Svg>
)
