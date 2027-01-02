import {
  isLocalKimiApiTarget,
  type SettingsNavigationTarget,
  type SettingsNavTarget
} from '@/components/settings/navigation/settings-navigation-types'
import { botSettingsTargetFromSectionId } from '@/components/settings/bots/bot-settings-section-ids'

/** The Settings pane (and repo or bot section) a palette settings result opens. */
export function getSettingsTargetFromSectionId(
  sectionId: string,
  targetSectionId?: string
): SettingsNavigationTarget {
  const target: SettingsNavigationTarget = sectionId.startsWith('repo-')
    ? { pane: 'repo', repoId: sectionId.slice('repo-'.length) }
    : (botSettingsTargetFromSectionId(sectionId) ?? {
        pane: sectionId as SettingsNavTarget,
        repoId: null
      })
  if (targetSectionId) {
    target.sectionId = targetSectionId
  }
  if (isLocalKimiApiTarget(sectionId, targetSectionId)) {
    target.hostScope = { kind: 'local' }
    target.intent = 'native-accounts'
  }
  return target
}
