import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { SettingsHeader } from '../navigation/SettingsHeader'
import { PROJECT_SETTINGS_SECTION_ID } from '../navigation/settings-navigation-types'
import { getGeneralSubPageTitle } from '../general/general-sub-pages'
import { getProjectSubPageTitle } from '../repository/project/ProjectSettingsHub'
import { ActiveSettingsSectionProvider } from '../section-layout/SettingsSection'
import { SettingsContentScrollElementProvider } from './settings-content-scroll-element'
import { SettingsSidebar } from '../navigation/SettingsSidebar'
import { cn } from '@/lib/class-names'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { SettingsInteractionController } from './use-settings-interaction-controller'
import { getSettingsHostServerName, type SettingsRenderContext } from './settings-render-context'
import { PickedSettingsHostProvider } from '../host-scope/setting-scope-label'
import {
  renderAccountsSettingsSection,
  renderAgentsSettingsSection,
  renderDesktopCapabilitySettingsSections,
  renderGlobalRulesSettingsSection,
  renderLinearSettingsSection,
  renderMcpServersSettingsSection,
  renderOrchestrationSettingsSection
} from './settings-capability-section-renderers'
import {
  renderArtifactsSettingsSection,
  renderSessionHistorySettingsSection,
  renderAutomationsSettingsSection,
  renderGeneralSettingsSection,
  renderIntegrationsSettingsSection,
  renderMobileSettingsSection,
  renderOrcaAccountSettingsSection,
  renderSetupGuideSettingsSection,
  renderShareSkillsSettingsSection,
  renderSharedLinksSettingsSection,
  renderWorkspaceCleanupSettingsSection
} from './settings-setup-workflow-section-renderers'
import {
  renderGitSettingsSection,
  renderTasksSettingsSection
} from './settings-git-task-section-renderers'
import {
  renderBrowserSettingsSection,
  renderFloatingWorkspaceSettingsSection,
  renderMobileEmulatorSettingsSection,
  renderQuickCommandsSettingsSection,
  renderTerminalSettingsSection
} from './settings-interface-primary-section-renderers'
import {
  renderAppearanceSettingsSection,
  renderChatSettingsSection,
  renderInputSettingsSection,
  renderNotificationsSettingsSection,
  renderShortcutsSettingsSection,
  renderStatsSettingsSection
} from './settings-interface-secondary-section-renderers'
import {
  renderDeveloperPermissionsSettingsSection,
  renderPrivacySettingsSection,
  renderServersSettingsSection,
  renderSshSettingsSection
} from './settings-remote-security-section-renderers'
import {
  renderAdvancedSettingsSection,
  renderDevSettingsSection,
  renderExperimentalSettingsSection,
  renderPluginsSettingsSection
} from './settings-advanced-section-renderers'
import { renderProjectSettingsSections } from './settings-project-section-renderer'
import { renderBotsSettingsSections } from '../bots/settings-bots-section-renderer'
import { botIdFromSettingsSectionId, isBotsSettingsSection } from '../bots/bot-settings-section-ids'
import {
  SettingsHostScopePicker,
  shouldShowSettingsHostScopePicker
} from '../host-scope/SettingsHostScopePicker'

export function renderSettingsLoading(
  interactions: SettingsInteractionController,
  t: Translate = translate
): React.JSX.Element {
  return (
    <div
      ref={interactions.setSettingsRootNode}
      className="settings-view-shell flex min-h-0 flex-1 overflow-hidden bg-background"
    >
      <div className="flex flex-1 items-center justify-center text-muted-foreground">
        {t('auto.components.settings.Settings.c7ad095d96', 'Loading settings...')}
      </div>
    </div>
  )
}

export function renderSettingsPage(
  context: SettingsRenderContext,
  t: Translate = translate
): React.JSX.Element {
  const { model, interactions, navigation, actions, view } = context
  return (
    <div
      ref={interactions.setSettingsRootNode}
      className="settings-view-shell flex min-h-0 flex-1 overflow-hidden bg-background"
    >
      <SettingsSidebar
        settings={model.settings}
        activeSectionId={model.activeSectionId}
        activeCheckout={view.activeCheckout}
        revealRequestTick={model.pendingNavRequestTick}
        generalGroups={view.generalNavGroups}
        repoSections={view.repoNavSections}
        projectTree={view.projectTree}
        searchCandidates={navigation.searchCandidates}
        searchInputRef={interactions.searchInputRef}
        // Deep-linked panes/modals own focus; plain entry focuses search.
        searchAutoFocus={model.settingsNavigationTarget == null}
        onBack={interactions.closeSettingsPageWithPromptGuard}
        onSelectSection={actions.scrollToSection}
        onOpenSearchResult={(result) => void actions.openSettingsSearchResult(result)}
      />

      <div data-settings-card="" className="flex min-h-0 min-w-0 flex-1 flex-col">
        <SettingsHeader
          groupTitle={
            model.activeSectionId.startsWith('repo-') || model.activeSectionId.startsWith('group-')
              ? t('settings.breadcrumb.projectSettings', 'Project Settings')
              : undefined
          }
          onGroup={
            model.activeSectionId.startsWith('repo-') || model.activeSectionId.startsWith('group-')
              ? () => void actions.scrollToSection(PROJECT_SETTINGS_SECTION_ID)
              : undefined
          }
          title={
            // A bot's page is under Bots; its view draws its own crumb below.
            (botIdFromSettingsSectionId(model.activeSectionId) !== null
              ? t('settings.bots.title', 'Bots')
              : navigation.navSections.find((section) => section.id === model.activeSectionId)
                  ?.title) ?? t('settings.breadcrumb.settings', 'Settings')
          }
          subPageTitle={
            model.settingsSearchQuery.trim()
              ? undefined
              : model.activeSectionId === 'general' && model.generalSubPage
                ? getGeneralSubPageTitle(model.generalSubPage, t)
                : model.activeSectionId === 'mcp-servers' && model.mcpServerSubPage
                  ? model.mcpServerSubPage.title
                  : model.activeSectionId.startsWith('repo-') && model.projectSubPage
                    ? getProjectSubPageTitle(model.projectSubPage, t)
                    : undefined
          }
          onRoot={
            model.activeSectionId !== 'general' || model.generalSubPage !== null
              ? () => void actions.scrollToSection('general')
              : undefined
          }
          onParent={() =>
            model.activeSectionId === 'mcp-servers'
              ? model.setMcpServerSubPage(null)
              : model.activeSectionId.startsWith('repo-')
                ? model.setProjectSubPage(null)
                : void actions.scrollToSection('general')
          }
          onClose={interactions.closeSettingsPageWithPromptGuard}
          scrollElement={interactions.contentScrollElement}
          hostPicker={
            !model.isWebClient &&
            !isBotsSettingsSection(model.activeSectionId) &&
            shouldShowSettingsHostScopePicker(
              model.settingsHostScope,
              model.runtimeEnvironments
            ) ? (
              <SettingsHostScopePicker
                scope={model.settingsHostScope}
                environments={model.runtimeEnvironments}
                onChoose={(choice) => {
                  if (
                    runtimeTargetEnvironmentId(choice) ===
                    runtimeTargetEnvironmentId(model.settingsHostScope.target)
                  ) {
                    return
                  }
                  void interactions
                    .confirmDiscardSourceControlAiPromptChanges()
                    .then((confirmed) => {
                      if (confirmed) {
                        model.setSettingsHostChoice(choice)
                      }
                    })
                }}
              />
            ) : null
          }
        />
        <div
          ref={interactions.setContentScrollNode}
          className={cn(
            'min-h-0 flex-1',
            // Why a stable gutter: pages that start or stop scrolling must not shift sideways.
            view.isFocusedShortcutsPane
              ? 'overflow-hidden'
              : 'overflow-y-auto scrollbar-sleek [scrollbar-gutter:stable]'
          )}
        >
          <div
            className={cn(
              'mx-auto flex w-full flex-col gap-6 px-8 pt-6',
              view.isFocusedShortcutsPane ? 'h-full pb-6' : 'pb-24',
              view.isFocusedSetupGuidePane || view.isWidePluginsPane ? 'max-w-6xl' : 'max-w-[784px]'
            )}
          >
            {navigation.visibleNavSections.length === 0 ? (
              <div className="flex min-h-[24rem] items-center justify-center rounded-2xl border border-dashed border-border/60 bg-card/30 text-sm text-muted-foreground">
                {t(
                  'auto.components.settings.Settings.noSettingsFoundForQuery',
                  'No settings found for "{{value0}}"',
                  { value0: model.settingsSearchQuery.trim() }
                )}
              </div>
            ) : (
              <SettingsContentScrollElementProvider value={interactions.contentScrollElement}>
                <ActiveSettingsSectionProvider value={model.activeSectionId}>
                  <PickedSettingsHostProvider
                    value={model.isWebClient ? null : getSettingsHostServerName(model, t)}
                  >
                    {renderAgentsSettingsSection(context, t)}
                    {renderGlobalRulesSettingsSection(context, t)}
                    {renderMcpServersSettingsSection(context, t)}
                    {renderAccountsSettingsSection(context, t)}
                    {renderOrchestrationSettingsSection(context, t)}
                    {renderLinearSettingsSection(context, t)}
                    {renderDesktopCapabilitySettingsSections(context, t)}
                    {renderOrcaAccountSettingsSection(context, t)}
                    {renderSetupGuideSettingsSection(context, t)}
                    {renderGeneralSettingsSection(context, t)}
                    {renderWorkspaceCleanupSettingsSection(context, t)}
                    {renderIntegrationsSettingsSection(context, t)}
                    {renderBotsSettingsSections(context)}
                    {renderMobileSettingsSection(context, t)}
                    {renderAutomationsSettingsSection(context, t)}
                    {renderArtifactsSettingsSection(context, t)}
                    {renderShareSkillsSettingsSection(context, t)}
                    {renderSharedLinksSettingsSection(context, t)}
                    {renderSessionHistorySettingsSection(context, t)}
                    {renderGitSettingsSection(context, t)}
                    {renderTasksSettingsSection(context, t)}
                    {renderTerminalSettingsSection(context, t)}
                    {renderQuickCommandsSettingsSection(context, t)}
                    {renderBrowserSettingsSection(context, t)}
                    {renderMobileEmulatorSettingsSection(context, t)}
                    {renderFloatingWorkspaceSettingsSection(context, t)}
                    {renderAppearanceSettingsSection(context, t)}
                    {renderChatSettingsSection(context)}
                    {renderInputSettingsSection(context, t)}
                    {renderNotificationsSettingsSection(context, t)}
                    {renderShortcutsSettingsSection(context, t)}
                    {renderStatsSettingsSection(context, t)}
                    {renderServersSettingsSection(context, t)}
                    {renderSshSettingsSection(context, t)}
                    {renderDeveloperPermissionsSettingsSection(context, t)}
                    {renderPrivacySettingsSection(context, t)}
                    {renderAdvancedSettingsSection(context, t)}
                    {renderDevSettingsSection(context, t)}
                    {renderExperimentalSettingsSection(context, t)}
                    {renderPluginsSettingsSection(context)}
                    {renderProjectSettingsSections(context, t)}
                  </PickedSettingsHostProvider>
                </ActiveSettingsSectionProvider>
              </SettingsContentScrollElementProvider>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
