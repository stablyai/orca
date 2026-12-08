import type { LucideIcon } from 'lucide-react-native'
import { EmptyState } from '../../ui/components/EmptyState'
import { View } from '../../ui/primitives'

/** A Home tab with nothing to list: every screen's empty state, its glyph, a title and a line. */
export function MobileHomeTabEmpty(props: {
  icon: LucideIcon
  title: string
  message?: string
  /** Centres in the space it is given, for a tab with nothing else on it but a foot. */
  centred?: boolean
}) {
  return (
    // In a scrolling list the state sits a little below the bar rather than mid-screen.
    <View className={props.centred ? 'flex-1' : 'mt-8'}>
      <EmptyState icon={props.icon} title={props.title} body={props.message} />
    </View>
  )
}
