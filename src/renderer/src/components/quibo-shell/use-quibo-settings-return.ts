import { useEffect, useRef } from 'react'
import type { TopLevelView } from '../../../../shared/ui-chrome/ui-chrome-types'
import type { QuiboSectionId } from './quibo-shell-types'

/** Closing Settings returns to the section it was opened from. */
export function useQuiboSettingsReturn(
  section: QuiboSectionId,
  activeView: TopLevelView,
  setSection: (section: QuiboSectionId) => void
): void {
  const lastNonSettingsSectionRef = useRef<QuiboSectionId>('home')
  const enteredSettingsRef = useRef(false)
  useEffect(() => {
    if (section !== 'settings') {
      lastNonSettingsSectionRef.current = section
      enteredSettingsRef.current = false
    } else if (activeView === 'settings') {
      enteredSettingsRef.current = true
    } else if (enteredSettingsRef.current) {
      enteredSettingsRef.current = false
      setSection(lastNonSettingsSectionRef.current)
    }
  }, [section, activeView, setSection])
}
