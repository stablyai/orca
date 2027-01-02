import { PanelLeft } from 'lucide-react'
import { isMainWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store'
import { Sheet, SheetContent, SheetTitle } from '../../ui/sheet'
import { Button } from '../../ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../ui/tooltip'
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
import { isNestedSettingsSection } from '../navigation/settings-pages'
import { getGeneralSubPageTitle } from '../general/general-sub-pages'
import { getProjectSubPageTitle } from '../repository/project/ProjectSettingsHub'
import {
  ActiveSettingsPageSectionsProvider,
  ActiveSettingsSectionProvider
} from '../section-layout/SettingsSection'
import { SettingsContentScrollElementProvider } from './settings-content-scroll-element'
import { useSettingsSetupGuideProgress } from '../setup-guide/settings-setup-guide-progress'
import { SettingsSidebar } from '../navigation/SettingsSidebar'
import { cn } from '@/lib/class-names'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { SettingsInteractionController } from './use-settings-interaction-controller'
import { getSettingsHostServerName, type SettingsRenderContext } from './settings-render-context'
import { PickedSettingsHostProvider } from '../host-scope/setting-scope-label'
import {
  LazyActiveSettingsSections,
  preloadSettingsSectionGroup
} from './settings-lazy-section-groups'
import { botIdFromSettingsSectionId, isBotsSettingsSection } from '../bots/bot-settings-section-ids'
import {
  SettingsHostScopePicker,
  shouldShowSettingsHostScopePicker
} from '../host-scope/SettingsHostScopePicker'
import {
  SettingsProjectHostPicker,
  SettingsSingleHostBadge
} from '../host-scope/SettingsProjectHostPicker'
import { isWslUncPath } from '../../../../../shared/file-access/wsl-paths'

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
    const checkoutHostId = getSettingsCheckoutHostId(view.activeCheckout)
    const isLocalWslCheckout =
      context.terminal?.localWslSupportedPlatform === true &&
      checkoutHostId === LOCAL_EXECUTION_HOST_ID &&
      isWslUncPath(view.activeCheckout.path)
    return showMultiHostContext ||
      checkoutHostId !== LOCAL_EXECUTION_HOST_ID ||
      isLocalWslCheckout ? (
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

function SettingsNavigation({
  context,
  browseLabel
}: {
  context: SettingsRenderContext
  browseLabel: string
}): React.JSX.Element {
  const t = useTranslate()
  const setupGuideProgress = useSettingsSetupGuideProgress()
  const { model, interactions, navigation, actions, view } = context
  const { compact, navigationOpen, setNavigationOpen, browseButtonRef, searchInputRef } =
    interactions
  const closeNavigation = (): void => {
    if (compact) {
      setNavigationOpen(false)
      model.setSettingsSearchQuery('')
    }
  }
  const pickedHostName = model.isWebClient ? null : getSettingsHostServerName(model, t)
  const sidebar = (
    <PickedSettingsHostProvider value={pickedHostName}>
      <SettingsSidebar
        settings={model.settings}
        setupGuideProgress={setupGuideProgress}
        activeSectionId={model.activeSectionId}
        activeCheckout={view.activeCheckout}
        revealRequestTick={model.pendingNavRequestTick}
        pageGroups={view.pageNavGroups}
        pageRows={view.pageRows}
        repoSections={view.repoNavSections}
        projectTree={view.projectTree}
        searchCandidates={navigation.searchCandidates}
        searchInputRef={interactions.searchInputRef}
        // Deep-linked panes/modals own focus; plain entry focuses search.
        inSheet={compact}
        searchAutoFocus={
          !compact &&
          interactions.contentScrollElement === null &&
          model.settingsNavigationTarget == null
        }
        onBack={interactions.closeSettingsPageWithPromptGuard}
        onSkipToContent={compact ? undefined : () => interactions.contentScrollElement?.focus()}
        onSelectSection={(id, checkout) => {
          closeNavigation()
          void actions.scrollToSection(id, checkout)
        }}
        onPreloadSection={preloadSettingsSectionGroup}
        onOpenSearchResult={(result) => {
          closeNavigation()
          void actions.openSettingsSearchResult(result)
        }}
      />
    </PickedSettingsHostProvider>
  )
  return compact ? (
    <Sheet
      open={navigationOpen}
      onOpenChange={(open) => (open ? setNavigationOpen(true) : closeNavigation())}
    >
      <SheetContent
        data-settings-navigation-sheet={isMainWindow() ? '' : undefined}
        side="left"
        aria-describedby={undefined}
        className="top-(--app-header-height) h-auto w-72 max-w-full"
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          searchInputRef.current?.focus()
          searchInputRef.current?.select()
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          browseButtonRef.current?.focus()
        }}
        onEscapeKeyDown={(event) => {
          if (useAppStore.getState().settingsSearchInputQuery) {
            event.preventDefault()
            model.setSettingsSearchQuery('')
            searchInputRef.current?.focus()
          }
        }}
      >
        <SheetTitle className="sr-only">{browseLabel}</SheetTitle>
        {sidebar}
      </SheetContent>
    </Sheet>
  ) : (
    sidebar
  )
}

export function renderSettingsPage(
  context: SettingsRenderContext,
  t: Translate = translate
): React.JSX.Element {
  const { model, interactions, navigation, actions, view } = context
  const { compact, navigationOpen, setNavigationOpen, browseButtonRef } = interactions
  const browseLabel = t('settings.navigation.browse', 'Browse settings')
  return (
    <div
      ref={interactions.setSettingsRootNode}
      className="settings-view-shell flex min-h-0 flex-1 overflow-hidden bg-background"
    >
      <SettingsNavigation context={context} browseLabel={browseLabel} />

      <div data-settings-card="" className="flex min-h-0 min-w-0 flex-1 flex-col">
        <SettingsHeader
          navigationToggle={
            compact ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    ref={browseButtonRef}
                    variant="ghost"
                    size="icon-sm"
                    aria-label={browseLabel}
                    aria-haspopup="dialog"
                    aria-expanded={navigationOpen}
                    onClick={() => setNavigationOpen(true)}
                  >
                    <PanelLeft />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{browseLabel}</TooltipContent>
              </Tooltip>
            ) : null
          }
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
              : (view.activePageRow?.title ??
                navigation.navSections.find((section) => section.id === model.activeSectionId)
                  ?.title)) ?? t('settings.breadcrumb.settings', 'Settings')
          }
          subPageTitle={
            model.settingsSearchQuery.trim()
              ? undefined
              : model.activeSectionId === 'general' && model.generalSubPage
                ? getGeneralSubPageTitle(model.generalSubPage, t)
                : model.activeSectionId === 'mcp-servers' && model.mcpServerSubPage
                  ? model.mcpServerSubPage.title
                  : isNestedSettingsSection(model.activeSectionId)
                    ? navigation.navSections.find((section) => section.id === model.activeSectionId)
                        ?.title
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
          hostPicker={renderSettingsHeaderHostPicker(context)}
        />
        <div
          ref={interactions.setContentScrollNode}
          data-settings-active-section={model.activeSectionId}
          tabIndex={-1}
          className={cn(
            'min-h-0 flex-1 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
            // Why a stable gutter: pages that start or stop scrolling must not shift sideways.
            view.isFocusedShortcutsPane
              ? 'overflow-hidden'
              : 'settings-content-scroll overflow-y-auto scrollbar-sleek [scrollbar-gutter:stable]'
          )}
        >
          <div
            className={cn(
              'mx-auto flex w-full flex-col px-3 pt-6 sm:px-8',
              navigation.activePageSectionIds.length > 1 ? 'gap-16' : 'gap-6',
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
                  <ActiveSettingsPageSectionsProvider value={navigation.activePageSectionIds}>
                    <PickedSettingsHostProvider
                      value={model.isWebClient ? null : getSettingsHostServerName(model, t)}
                    >
                      <LazyActiveSettingsSections context={context} t={t} />
                    </PickedSettingsHostProvider>
                  </ActiveSettingsPageSectionsProvider>
                </ActiveSettingsSectionProvider>
              </SettingsContentScrollElementProvider>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
