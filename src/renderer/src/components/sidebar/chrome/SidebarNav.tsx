import React from 'react'
import { BookOpen, CalendarClock, EyeOff, Files, Search, Smartphone, Workflow } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useAppStore } from '@/store/index'
import { cn } from '@/lib/class-names'
import { useShortcutKeyComboDetails } from '@/lib/keyboard/useShortcutLabel'
import { ShortcutKeyCombo } from '@/components/ui/ShortcutKeyCombo'
import { useMobileSidebarOnboardingBadge } from './mobile-sidebar-onboarding-badge'
import { ContextMenu, ContextMenuTrigger } from '@/components/ui/context-menu'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { SetupGuideSidebarEntry } from '../../setup-guide/SetupGuideSidebarEntry'
import { HideSidebarMenu, SIDEBAR_NAV_DIMMED_ICON_CLASS_NAME } from './sidebar-nav-controls'
import { useTranslate } from '@/i18n/use-translate'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { useBotsEnabled } from '@/lib/bot-catalog'
import { selectAppRailVisible } from '../../app-rail/app-rail-layout'
import { useCurrentWindowProjectClaim } from '@/lib/workspace/ownership/window-ownership-client'
import { findProjectWindowRepo } from '@/lib/workspace/creation/project-window-create-target'
import { appStoreActions } from '@/store/actions'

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

export function shouldShowOrchestrationButton(
  settings: Partial<Pick<GlobalSettings, 'showOrchestrationButton'>> | null | undefined
): boolean {
  return settings?.showOrchestrationButton === true
}

export function shouldShowOrchestrationSidebarButton(
  settings: Partial<Pick<GlobalSettings, 'showOrchestrationSidebarButton'>> | null | undefined
): boolean {
  return settings?.showOrchestrationSidebarButton !== false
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

const AgentDashboardSidebarEntry = lazyWithRetry(
  () => import('../../dashboard/sidebar/AgentDashboardSidebarEntry')
)
const LazySidebarTaskNavButton = lazyWithRetry(
  () =>
    import('./SidebarTaskNavButton').then((module) => ({
      default: module.SidebarTaskNavButton
    })),
  { reloadKey: 'sidebar-task-nav-button' }
)

const SidebarNav = React.memo(function SidebarNav({
  projectScoped = false
}: {
  projectScoped?: boolean
}) {
  const t = useTranslate()
  const botsEnabled = useBotsEnabled()
  // Subscribe across this memo boundary; translate still handles pseudo-localization.
  useTranslation()
  const projectClaim = useCurrentWindowProjectClaim()
  const repos = useAppStore((s) => s.repos)
  const projectName = React.useMemo(() => {
    if (!projectScoped || !projectClaim) {
      return null
    }
    return findProjectWindowRepo(repos, projectClaim)?.displayName ?? projectClaim.repoId
  }, [projectClaim, projectScoped, repos])
  const worktreePaletteShortcutCombos = useShortcutKeyComboDetails('worktree.palette')
  const openAutomationsPage = appStoreActions.openAutomationsPage
  const openOrchestrationPage = appStoreActions.openOrchestrationPage
  const openMobilePage = appStoreActions.openMobilePage
  const openArtifactsPage = appStoreActions.openArtifactsPage
  const openSkillsPage = appStoreActions.openSkillsPage
  const openModal = appStoreActions.openModal
  const updateSettings = appStoreActions.updateSettings
  const activeView = useAppStore((s) => s.activeView)
  const showAgentDashboardButton = useAppStore((s) => shouldShowAgentDashboardButton(s.settings))
  const showAutomationsButton = useAppStore((s) => shouldShowAutomationsButton(s.settings))
  const showOrchestrationButton = useAppStore((s) =>
    shouldShowOrchestrationSidebarButton(s.settings)
  )
  const showMobileButton = useAppStore((s) => shouldShowMobileButton(s.settings))
  const showArtifactsButton = useAppStore((s) => shouldShowArtifactsButton(s.settings))
  const showSkillsButton = useAppStore((s) => shouldShowSkillsButton(s.settings))
  const automationsActive = activeView === 'automations'
  const orchestrationActive = activeView === 'orchestration'
  // With the experimental rail on, Tasks, Automations, Artifacts, Skills and Orca Mobile live on the rail instead.
  const appRailVisible = useAppStore(selectAppRailVisible)
  const mobileActive = activeView === 'mobile'
  const artifactsActive = activeView === 'artifacts'
  const skillsActive = activeView === 'skills'
  // The badge's paired-device lookup runs only while the list shows the Mobile row.
  const mobileOnboardingBadge = useMobileSidebarOnboardingBadge(
    !projectScoped && showMobileButton && !appRailVisible
  )
  const hideAutomationsButton = React.useCallback(() => {
    void updateSettings({ showAutomationsButton: false })
  }, [updateSettings])
  const hideOrchestrationButton = React.useCallback(() => {
    void updateSettings({ showOrchestrationSidebarButton: false })
  }, [updateSettings])
  const hideMobileButton = React.useCallback(() => {
    void updateSettings({ showMobileButton: false })
  }, [updateSettings])
  const hideArtifactsButton = React.useCallback(() => {
    void updateSettings({ showArtifactsButton: false })
  }, [updateSettings])
  const hideSkillsButton = React.useCallback(() => {
    void updateSettings({ showSkillsButton: false })
  }, [updateSettings])

  return (
    <div
      className="flex flex-col gap-0.5 px-2 pt-2 pb-1"
      data-contextual-tour-target="sidebar-navigation"
    >
      <button
        type="button"
        onClick={() => openModal('worktree-palette')}
        aria-label={
          projectName
            ? t('sidebar.projectWindow.searchProject', 'Search {{project}}', {
                project: projectName
              })
            : botsEnabled
              ? t('bots.palette.sidebarSearchLabel', 'Search bots, workspaces, and browser tabs')
              : t(
                  'auto.components.sidebar.SidebarNav.0c3395fd32',
                  'Search worktrees and browser tabs'
                )
        }
        className="group flex w-full items-center gap-2 rounded-md bg-worktree-sidebar-foreground/5 px-2 py-1.5 text-left text-[13px] font-medium tracking-tight text-worktree-sidebar-foreground/60 transition-colors hover:bg-worktree-sidebar-foreground/8"
      >
        <Search
          className={`size-4 shrink-0 ${SIDEBAR_NAV_DIMMED_ICON_CLASS_NAME}`}
          strokeWidth={1.75}
        />
        <span className="min-w-0 flex-1 truncate">
          {projectName
            ? t('sidebar.projectWindow.searchProject', 'Search {{project}}', {
                project: projectName
              })
            : t('auto.components.sidebar.SidebarNav.80611a8b10', 'Search')}
        </span>
        <span className="pointer-events-none hidden shrink-0 items-center gap-1 group-hover:flex group-focus-within:flex">
          {worktreePaletteShortcutCombos.map((combo) => (
            <ShortcutKeyCombo
              key={combo.keys.join('-')}
              keys={combo.keys}
              doubleTap={combo.doubleTap}
              className="inline-flex gap-0.5"
              keyCapClassName="min-w-4 border-worktree-sidebar-border/80 bg-worktree-sidebar-foreground/8 px-1 py-px text-[9px] text-worktree-sidebar-foreground/55 shadow-none"
              separatorClassName="text-[9px] text-worktree-sidebar-foreground/45"
            />
          ))}
        </span>
      </button>
      {projectScoped ? null : (
        <>
          <SetupGuideSidebarEntry />
          {appRailVisible ? null : (
            <React.Suspense fallback={null}>
              <LazySidebarTaskNavButton />
            </React.Suspense>
          )}
          {showArtifactsButton && !appRailVisible ? (
            <ContextMenu>
              <ContextMenuTrigger asChild>
                <button
                  type="button"
                  onClick={openArtifactsPage}
                  aria-current={artifactsActive ? 'page' : undefined}
                  className={cn(
                    'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] font-medium tracking-tight transition-colors',
                    artifactsActive
                      ? 'bg-worktree-sidebar-accent text-worktree-sidebar-accent-foreground'
                      : 'text-worktree-sidebar-foreground/60 hover:bg-worktree-sidebar-foreground/8'
                  )}
                >
                  <Files
                    className={cn(
                      'size-4 shrink-0',
                      !artifactsActive && SIDEBAR_NAV_DIMMED_ICON_CLASS_NAME
                    )}
                    strokeWidth={artifactsActive ? 2.25 : 1.75}
                  />
                  <span className="flex-1">
                    {t('auto.components.sidebar.SidebarNav.artifacts', 'Artifacts')}
                  </span>
                </button>
              </ContextMenuTrigger>
              <HideSidebarMenu onHide={hideArtifactsButton} />
            </ContextMenu>
          ) : null}
          {showSkillsButton && !appRailVisible ? (
            <ContextMenu>
              <ContextMenuTrigger asChild>
                <button
                  type="button"
                  onClick={openSkillsPage}
                  aria-current={skillsActive ? 'page' : undefined}
                  className={cn(
                    'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] font-medium tracking-tight transition-colors',
                    skillsActive
                      ? 'bg-worktree-sidebar-accent text-worktree-sidebar-accent-foreground'
                      : 'text-worktree-sidebar-foreground/60 hover:bg-worktree-sidebar-foreground/8'
                  )}
                >
                  <BookOpen
                    className={cn(
                      'size-4 shrink-0',
                      !skillsActive && SIDEBAR_NAV_DIMMED_ICON_CLASS_NAME
                    )}
                    strokeWidth={skillsActive ? 2.25 : 1.75}
                  />
                  <span className="flex-1">
                    {t('auto.components.sidebar.SidebarNav.skills', 'Skills')}
                  </span>
                </button>
              </ContextMenuTrigger>
              <HideSidebarMenu onHide={hideSkillsButton} />
            </ContextMenu>
          ) : null}
          {showAutomationsButton && !appRailVisible ? (
            <ContextMenu>
              <ContextMenuTrigger asChild>
                <button
                  type="button"
                  onClick={openAutomationsPage}
                  aria-current={automationsActive ? 'page' : undefined}
                  className={cn(
                    'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] font-medium tracking-tight transition-colors',
                    automationsActive
                      ? 'bg-worktree-sidebar-accent text-worktree-sidebar-accent-foreground'
                      : 'text-worktree-sidebar-foreground/60 hover:bg-worktree-sidebar-foreground/8'
                  )}
                >
                  <CalendarClock
                    className={cn(
                      'size-4 shrink-0',
                      !automationsActive && SIDEBAR_NAV_DIMMED_ICON_CLASS_NAME
                    )}
                    strokeWidth={automationsActive ? 2.25 : 1.75}
                  />
                  <span className="flex-1">
                    {t('auto.components.sidebar.SidebarNav.f323383e9a', 'Automations')}
                  </span>
                </button>
              </ContextMenuTrigger>
              <HideSidebarMenu onHide={hideAutomationsButton} />
            </ContextMenu>
          ) : null}
          {showOrchestrationButton && !appRailVisible ? (
            <ContextMenu>
              <ContextMenuTrigger asChild>
                <button
                  type="button"
                  onClick={() => openOrchestrationPage()}
                  aria-current={orchestrationActive ? 'page' : undefined}
                  className={cn(
                    'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] font-medium tracking-tight transition-colors',
                    orchestrationActive
                      ? 'bg-worktree-sidebar-accent text-worktree-sidebar-accent-foreground'
                      : 'text-worktree-sidebar-foreground/60 hover:bg-worktree-sidebar-foreground/8'
                  )}
                >
                  <Workflow
                    className={cn(
                      'size-4 shrink-0',
                      !orchestrationActive && SIDEBAR_NAV_DIMMED_ICON_CLASS_NAME
                    )}
                    strokeWidth={orchestrationActive ? 2.25 : 1.75}
                  />
                  <span className="flex-1">
                    {t('orchestrationCharts.nav.label', 'Orchestration')}
                  </span>
                </button>
              </ContextMenuTrigger>
              <HideSidebarMenu onHide={hideOrchestrationButton} />
            </ContextMenu>
          ) : null}
          {showAgentDashboardButton ? (
            <React.Suspense fallback={null}>
              <AgentDashboardSidebarEntry />
            </React.Suspense>
          ) : null}
          {showMobileButton && !appRailVisible ? (
            <ContextMenu>
              <ContextMenuTrigger asChild>
                <div
                  className={cn(
                    'group flex w-full items-center rounded-md text-[13px] font-medium tracking-tight transition-colors',
                    mobileActive
                      ? 'bg-worktree-sidebar-accent text-worktree-sidebar-accent-foreground'
                      : 'text-worktree-sidebar-foreground/60 hover:bg-worktree-sidebar-foreground/8'
                  )}
                >
                  <button
                    type="button"
                    onClick={() => {
                      mobileOnboardingBadge.dismiss()
                      openMobilePage()
                    }}
                    aria-current={mobileActive ? 'page' : undefined}
                    className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-left"
                  >
                    <Smartphone
                      className={cn(
                        'size-4 shrink-0',
                        !mobileActive && SIDEBAR_NAV_DIMMED_ICON_CLASS_NAME
                      )}
                      strokeWidth={mobileActive ? 2.25 : 1.75}
                    />
                    <span className="min-w-0 flex-1 truncate">
                      {t('auto.components.sidebar.SidebarNav.1b5c41caee', 'Orca Mobile')}
                    </span>
                    {mobileOnboardingBadge.visible ? (
                      <span className="shrink-0 rounded-full bg-primary px-1.5 py-px text-[10px] font-semibold text-primary-foreground">
                        {t('auto.components.sidebar.SidebarNav.c86d83b5c3', 'New')}
                      </span>
                    ) : null}
                  </button>
                  {mobileOnboardingBadge.hasPairedDevice ? (
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          className={cn(
                            'mr-1 text-worktree-sidebar-foreground/55 hover:bg-worktree-sidebar-foreground/10 hover:text-worktree-sidebar-foreground',
                            mobileActive &&
                              'text-worktree-sidebar-accent-foreground/70 hover:text-worktree-sidebar-accent-foreground'
                          )}
                          onClick={(event) => {
                            event.stopPropagation()
                            hideMobileButton()
                          }}
                          aria-label={t(
                            'auto.components.sidebar.SidebarNav.d599269755',
                            'Hide from sidebar'
                          )}
                        >
                          <EyeOff className="size-3.5" />
                        </Button>
                      </TooltipTrigger>
                      <TooltipContent side="top" sideOffset={4}>
                        {t('auto.components.sidebar.SidebarNav.d599269755', 'Hide from sidebar')}
                      </TooltipContent>
                    </Tooltip>
                  ) : null}
                </div>
              </ContextMenuTrigger>
              <HideSidebarMenu onHide={hideMobileButton} />
            </ContextMenu>
          ) : null}
        </>
      )}
    </div>
  )
})

export default SidebarNav
