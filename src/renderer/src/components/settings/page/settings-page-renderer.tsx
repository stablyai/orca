import { SettingsHeader } from '../navigation/SettingsHeader'
import { getGeneralSubPageTitle } from '../general/general-sub-pages'
import { ActiveSettingsSectionProvider } from '../section-layout/SettingsSection'
import { SettingsContentScrollElementProvider } from './settings-content-scroll-element'
import { SettingsSidebar } from '../navigation/SettingsSidebar'
import { SettingsShellLayout } from './settings-shell-layout'
import { SettingsCompactBackRow, SettingsCompactHostRow } from '../navigation/SettingsCompactRows'
import { cn } from '@/lib/class-names'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { SettingsInteractionController } from './use-settings-interaction-controller'
import type { SettingsRenderContext } from './settings-render-context'
import {
  renderAccountsSettingsSection,
  renderAgentsSettingsSection,
  renderDesktopCapabilitySettingsSections,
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
import { settingsSubPageKey, showsSettingsCompactBackRow } from './settings-compact-back-row'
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
  const subPageTitle = model.settingsSearchQuery.trim()
    ? undefined
    : model.activeSectionId === 'general' && model.generalSubPage
      ? getGeneralSubPageTitle(model.generalSubPage, t)
      : model.activeSectionId === 'mcp-servers' && model.mcpServerSubPage
        ? model.mcpServerSubPage.title
        : undefined
  const subPageKey = settingsSubPageKey(
    model.activeSectionId,
    model.generalSubPage,
    model.mcpServerSubPage?.id ?? null
  )
  const sectionTitle =
    // A bot's page is under Bots; its view draws its own crumb below.
    (botIdFromSettingsSectionId(model.activeSectionId) !== null
      ? t('settings.bots.title', 'Bots')
      : navigation.navSections.find((section) => section.id === model.activeSectionId)?.title) ??
    t('settings.breadcrumb.settings', 'Settings')
  // General and MCP share one parent action: a same-section pick clears the sub-page, scroll and pending work.
  const onParent = (): Promise<boolean> => actions.scrollToSection(model.activeSectionId)
  const hostPicker =
    !model.isWebClient &&
    !isBotsSettingsSection(model.activeSectionId) &&
    shouldShowSettingsHostScopePicker(model.settingsHostScope, model.runtimeEnvironments) ? (
      <SettingsHostScopePicker
        scope={model.settingsHostScope}
        environments={model.runtimeEnvironments}
        onChoose={model.setSettingsHostChoice}
      />
    ) : null
  return (
    <SettingsShellLayout
      interactions={interactions}
      activeSectionId={model.activeSectionId}
      entryHasTarget={model.settingsNavigationTarget != null}
      subPageKey={subPageKey}
      sidebar={
        <SettingsSidebar
          settings={model.settings}
          activeSectionId={model.activeSectionId}
          generalGroups={view.generalNavGroups}
          repoSections={view.repoNavSections}
          searchCandidates={navigation.searchCandidates}
          searchInputRef={interactions.searchInputRef}
          // Deep-linked panes/modals own focus; plain entry focuses search (wide only).
          searchAutoFocus={model.settingsNavigationTarget == null}
          onBack={interactions.closeSettingsPageWithPromptGuard}
          onSelectSection={actions.scrollToSection}
          onOpenSearchResult={actions.openSettingsSearchResult}
        />
      }
      header={
        <SettingsHeader
          title={sectionTitle}
          subPageTitle={subPageTitle}
          onParent={onParent}
          onClose={interactions.closeSettingsPageWithPromptGuard}
          hostPicker={hostPicker}
        />
      }
      content={
        <div
          ref={interactions.setContentScrollNode}
          data-settings-content-scroller=""
          className={cn(
            'min-h-0 flex-1',
            // Why a stable gutter: pages that start or stop scrolling must not shift sideways.
            view.isFocusedShortcutsPane
              ? // Compact unpins focused Shortcuts so the host row and the whole pane share one scroller.
                'overflow-hidden scrollbar-sleek group-data-[compact]/settings-shell:overflow-y-auto group-data-[compact]/settings-shell:[scrollbar-gutter:stable]'
              : 'overflow-y-auto scrollbar-sleek [scrollbar-gutter:stable]'
          )}
        >
          <div
            className={cn(
              'mx-auto flex w-full flex-col gap-6 px-8 pt-6 group-data-[compact]/settings-shell:px-4',
              view.isFocusedShortcutsPane
                ? 'h-full pb-6 group-data-[compact]/settings-shell:h-auto'
                : 'pb-24',
              view.isFocusedSetupGuidePane || view.isWidePluginsPane ? 'max-w-6xl' : 'max-w-[784px]'
            )}
          >
            {subPageTitle && showsSettingsCompactBackRow(subPageKey) ? (
              <SettingsCompactBackRow parentTitle={sectionTitle} onParent={onParent} />
            ) : null}
            {hostPicker ? <SettingsCompactHostRow>{hostPicker}</SettingsCompactHostRow> : null}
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
                  {renderAgentsSettingsSection(context, t)}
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
                </ActiveSettingsSectionProvider>
              </SettingsContentScrollElementProvider>
            )}
          </div>
        </div>
      }
    />
  )
}
