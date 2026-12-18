import { appStoreActions } from '@/store/actions'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'

export function shouldShowMobileButton(
  settings: Partial<Pick<GlobalSettings, 'showMobileButton'>> | null | undefined
): boolean {
  // Default-off: existing profiles without a choice were migrated to an explicit true on load.
  return settings?.showMobileButton === true
}

export function shouldShowAutomationsButton(
  settings: Partial<Pick<GlobalSettings, 'showAutomationsButton'>> | null | undefined
): boolean {
  return settings?.showAutomationsButton !== false
}

export function shouldShowArtifactsButton(
  settings: Partial<Pick<GlobalSettings, 'showArtifactsButton'>> | null | undefined
): boolean {
  return settings?.showArtifactsButton === true
}

export function shouldShowSkillsButton(
  settings: Partial<Pick<GlobalSettings, 'showSkillsButton'>> | null | undefined
): boolean {
  return settings?.showSkillsButton === true
}

export function shouldShowAgentDashboardButton(
  settings: Partial<Pick<GlobalSettings, 'experimentalAgentDashboardPopout'>> | null | undefined
): boolean {
  return settings?.experimentalAgentDashboardPopout === true
}

export function hideAutomationsButton(): void {
  void appStoreActions.updateSettings({ showAutomationsButton: false })
}

export function hideMobileButton(): void {
  void appStoreActions.updateSettings({ showMobileButton: false })
}

export function hideArtifactsButton(): void {
  void appStoreActions.updateSettings({ showArtifactsButton: false })
}

export function hideSkillsButton(): void {
  void appStoreActions.updateSettings({ showSkillsButton: false })
}
