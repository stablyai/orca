import type { TopLevelView } from '../../../../shared/ui-chrome/ui-chrome-types'
import type { QuiboSectionId } from './quibo-shell-types'

export function sectionToTopLevelView(section: QuiboSectionId): TopLevelView {
  if (section === 'agents') {
    return 'terminal'
  }
  if (section === 'tasks') {
    return 'tasks'
  }
  if (section === 'automations') {
    return 'automations'
  }
  if (section === 'settings') {
    return 'settings'
  }
  // Not 'factory' for the Factory section: that is the plugin panel's own full page.
  return 'activity'
}
