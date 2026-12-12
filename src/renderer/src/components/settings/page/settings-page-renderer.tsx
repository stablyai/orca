import { SettingsHeader } from '../navigation/SettingsHeader'
import { PROJECT_SETTINGS_SECTION_ID } from '../navigation/settings-navigation-types'
import { getSettingsCheckoutHostId } from '../navigation/settings-checkout-list'
import { getSettingsGroupSectionId } from '../navigation/settings-project-tree'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { projectGroupHookOwner } from '../../../../../shared/workspace-setup/hooks/workspace-hook-owner'
import { getGeneralSubPageTitle } from '../general/general-sub-pages'
import { getProjectSubPageTitle } from '../repository/project/ProjectSettingsHub'
import { ActiveSettingsSectionProvider } from '../section-layout/SettingsSection'
import { SettingsContentScrollElementProvider } from './settings-content-scroll-element'
import { SettingsSidebar } from '../navigation/SettingsSidebar'
import { SettingsShellLayout } from './settings-shell-layout'
import { SettingsCompactBackRow, SettingsCompactHostRow } from '../navigation/SettingsCompactRows'
import { cn } from '@/lib/class-names'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { SettingsInteractionController } from './use-settings-interaction-controller'
import { getSettingsHostServerName, type SettingsRenderContext } from './settings-render-context'
import { PickedSettingsHostProvider } from '../host-scope/setting-scope-label'
import {
  LazyActiveSettingsSections,
  preloadSettingsSectionGroup
} from './settings-lazy-section-groups'
import { botIdFromSettingsSectionId, isBotsSettingsSection } from '../bots/bot-settings-section-ids'
import { settingsSubPageKey, showsSettingsCompactBackRow } from './settings-compact-back-row'
import {
  SettingsHostScopePicker,
  shouldShowSettingsHostScopePicker
} from '../host-scope/SettingsHostScopePicker'
import {
  SettingsProjectHostPicker,
  SettingsSingleHostBadge
} from '../host-scope/SettingsProjectHostPicker'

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

function renderSettingsHeaderHostPicker(context: SettingsRenderContext): React.ReactNode {
  const { model, view } = context
  if (
    isBotsSettingsSection(model.activeSectionId) ||
    model.activeSectionId === PROJECT_SETTINGS_SECTION_ID
  ) {
    return null
  }
  const showMultiHostContext =
    !model.isWebClient &&
    shouldShowSettingsHostScopePicker(model.settingsHostScope, model.runtimeEnvironments)

  if (view.activeProject && view.activeCheckout) {
    const activeProject = view.activeProject
    if (activeProject.setups.length > 1) {
      return (
        <SettingsProjectHostPicker
          project={activeProject}
          activeCheckout={view.activeCheckout}
          onSelect={(setup) => {
            model.setSettingsProjectHostSelection(
              activeProject.selectionKey,
              setup.hostId,
              setup.id
            )
            if (model.isWebClient) {
              return
            }
            const parsed = parseExecutionHostId(setup.hostId)
            if (parsed?.kind === 'local') {
              model.setSettingsHostChoice({ kind: 'local' })
            } else if (
              parsed?.kind === 'runtime' &&
              model.runtimeEnvironments.some((env) => env.id === parsed.environmentId)
            ) {
              model.setSettingsHostChoice({
                kind: 'environment',
                environmentId: parsed.environmentId
              })
            }
          }}
        />
      )
    }
    return showMultiHostContext ||
      getSettingsCheckoutHostId(view.activeCheckout) !== LOCAL_EXECUTION_HOST_ID ? (
      <SettingsSingleHostBadge setup={view.activeCheckout} />
    ) : null
  }

  if (model.activeSectionId.startsWith('group-')) {
    const activeGroup = model.hookSettingsGroups.find((group) => {
      const owner = projectGroupHookOwner(group)
      return owner !== null && getSettingsGroupSectionId(owner.id) === model.activeSectionId
    })
    if (!activeGroup) {
      return null
    }
    const groupHostId = getRepoExecutionHostId(activeGroup)
    return showMultiHostContext || groupHostId !== LOCAL_EXECUTION_HOST_ID ? (
      <SettingsSingleHostBadge hostId={groupHostId} path={activeGroup.parentPath ?? undefined} />
    ) : null
  }

  return showMultiHostContext ? (
    <SettingsHostScopePicker
      scope={model.settingsHostScope}
      environments={model.runtimeEnvironments}
      onChoose={model.setSettingsHostChoice}
    />
  ) : null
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
        : model.activeSectionId.startsWith('repo-') && model.projectSubPage
          ? getProjectSubPageTitle(model.projectSubPage, t)
          : undefined
  const subPageKey = settingsSubPageKey(
    model.activeSectionId,
    model.generalSubPage,
    model.mcpServerSubPage?.id ?? null,
    model.projectSubPage
  )
  const sectionTitle =
    // A bot's page is under Bots; its view draws its own crumb below.
    (botIdFromSettingsSectionId(model.activeSectionId) !== null
      ? t('settings.bots.title', 'Bots')
      : navigation.navSections.find((section) => section.id === model.activeSectionId)?.title) ??
    t('settings.breadcrumb.settings', 'Settings')
  // General and MCP share one parent action: a same-section pick clears the sub-page, scroll and pending work.
  const onParent = (): Promise<boolean> => actions.scrollToSection(model.activeSectionId)
  // Compact moves the header's host control into the page (SettingsCompactHostRow), so both share it.
  const hostPicker = renderSettingsHeaderHostPicker(context)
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
          activeCheckout={view.activeCheckout}
          revealRequestTick={model.pendingNavRequestTick}
          generalGroups={view.generalNavGroups}
          repoSections={view.repoNavSections}
          projectTree={view.projectTree}
          searchCandidates={navigation.searchCandidates}
          searchInputRef={interactions.searchInputRef}
          // Deep-linked panes/modals own focus; plain entry focuses search (wide only).
          searchAutoFocus={model.settingsNavigationTarget == null}
          onBack={interactions.closeSettingsPageWithPromptGuard}
          onSelectSection={actions.scrollToSection}
          onPreloadSection={preloadSettingsSectionGroup}
          onOpenSearchResult={actions.openSettingsSearchResult}
        />
      }
      header={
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
          onRoot={
            model.activeSectionId !== 'general' || model.generalSubPage !== null
              ? () => void actions.scrollToSection('general')
              : undefined
          }
          title={sectionTitle}
          subPageTitle={subPageTitle}
          onParent={onParent}
          onClose={interactions.closeSettingsPageWithPromptGuard}
          scrollElement={interactions.contentScrollElement}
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
                  <PickedSettingsHostProvider
                    value={model.isWebClient ? null : getSettingsHostServerName(model, t)}
                  >
                    <LazyActiveSettingsSections context={context} t={t} />
                  </PickedSettingsHostProvider>
                </ActiveSettingsSectionProvider>
              </SettingsContentScrollElementProvider>
            )}
          </div>
        </div>
      }
    />
  )
}
