import type React from 'react'
import { Pin } from 'lucide-react-native'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useMobileColors } from '../theme/use-mobile-color-scheme'

/** A pinned Bots row's title mark (a pin after any other mark, as the desktop's) and the title its
 *  screen reader label says, "Pinned" included. */
export function useMobileBotRowPin(
  pinned: boolean,
  title: string,
  titleMark: React.ReactNode
): { titleMark: React.ReactNode; spokenTitle: string } {
  const colors = useMobileColors()
  const t = useMobileTranslation()
  if (!pinned) {
    return { titleMark, spokenTitle: title }
  }
  return {
    titleMark: (
      <>
        {titleMark}
        <Pin size={12} color={colors.textMuted} />
      </>
    ),
    spokenTitle: `${title}, ${t('bots.row.pinned', 'Pinned')}`
  }
}
