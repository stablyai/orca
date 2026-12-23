import type { TopLevelView } from '../../../../shared/ui-chrome/ui-chrome-types'
import type { QuiboSectionId } from './quibo-shell-types'

export function sectionToTopLevelView(section: QuiboSectionId): TopLevelView {
  if (section === 'agents') {
    return 'terminal'
  }
  // Not 'tasks', 'automations' or 'factory': on those pages Orca's sidebar shortcut leaves for its workspace list.
  return 'activity'
}
