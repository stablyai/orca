import type {
  SettingsNavigationTarget,
  SettingsNavTarget
} from '@/components/settings/navigation/settings-navigation-types'
import { botSettingsTargetFromSectionId } from '@/components/settings/bots/bot-settings-section-ids'
import { REX_BACKEND_SETTINGS_SECTION_ID } from '@/components/settings/terminal/rex-backend-search'

/** The Settings pane and subsection a palette settings result opens. */
export function getSettingsTargetFromSectionId(
  sectionId: string,
  targetSectionId?: string
): SettingsNavigationTarget {
  if (sectionId.startsWith('repo-')) {
    return { pane: 'repo', repoId: sectionId.slice('repo-'.length) }
  }
  const pane = sectionId as SettingsNavTarget
  const target = botSettingsTargetFromSectionId(sectionId) ?? { pane, repoId: null }
  return {
    ...target,
    ...(targetSectionId ? { sectionId: targetSectionId } : {}),
    ...(pane === 'terminal' && targetSectionId === REX_BACKEND_SETTINGS_SECTION_ID
      ? { hostScope: { kind: 'local' } }
      : {})
  }
}
