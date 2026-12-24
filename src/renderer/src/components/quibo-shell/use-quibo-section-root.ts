import { useState } from 'react'
import type { QuiboSectionId } from './quibo-shell-types'

/**
 * The one way to a section from the sidebar and every other link: always to its root view, also
 * from one of its own sub-pages. `leave` closes what the shell keeps open; `visit` keys the
 * section's view, so what a view keeps itself goes too, as if the person had left and come back.
 */
export function useQuiboSectionRoot(
  setSection: (section: QuiboSectionId) => void,
  leave: readonly (() => void)[]
): { visit: number; goToSection: (section: QuiboSectionId) => void } {
  const [visit, setVisit] = useState(0)
  return {
    visit,
    goToSection: (section) => {
      for (const close of leave) {
        close()
      }
      setVisit((last) => last + 1)
      setSection(section)
    }
  }
}
