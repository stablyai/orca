import { AlarmClock, Check, Clock } from 'lucide-react-native'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'

/** What the user did with a thread, in place of its agent's state. */
export function ThreadPlaceGlyph({ mark }: { mark: 'snoozed' | 'done' | 'woke' }) {
  const colors = useMobileColors()
  switch (mark) {
    case 'snoozed':
      return <Clock size={16} color={colors.textMuted} strokeWidth={2} />
    case 'done':
      return <Check size={16} color={colors.textMuted} strokeWidth={2.2} />
    case 'woke':
      return <AlarmClock size={17} color={colors.textPrimary} strokeWidth={2} />
  }
}
