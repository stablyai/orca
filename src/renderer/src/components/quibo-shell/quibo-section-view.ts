import { useAppStore } from '@/store'
import type { TopLevelView } from '../../../../shared/ui-chrome/ui-chrome-types'
import type { QuiboSectionId } from './quibo-shell-types'

export function sectionToTopLevelView(section: QuiboSectionId): TopLevelView {
  if (section === 'agents') {
    return 'terminal'
  }
  // Not 'tasks', 'automations' or 'factory': on those pages Orca's sidebar shortcut leaves for its workspace list.
  return 'activity'
}

/** Orca's page closes on Escape to the view it was opened from, and a terminal there would read as a reveal. */
export function keepAutomationsOnClose(): void {
  useAppStore.setState({ previousViewBeforeAutomations: 'activity' })
}
