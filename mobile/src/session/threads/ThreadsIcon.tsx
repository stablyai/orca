import { HOME_TAB_ICONS } from '../../home/tabs/home-tab-icons'

const HomeThreadsIcon = HOME_TAB_ICONS.agents

/** Home's Threads mark, as a bar button's icon. */
export const ThreadsIcon = ({ color = '' }: { color?: string }) => (
  <HomeThreadsIcon size={26} color={color} active />
)
