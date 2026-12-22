import { lazyWithPreload } from '@/app-shell/startup/lazy-with-retry'

export const MainSidebarBotsSection = lazyWithPreload(() =>
  import('@/components/bots/SidebarBotsSectionGate').then((module) => ({
    default: module.SidebarBotsSectionGate
  }))
)

export const MainSidebarBotGroupsSection = lazyWithPreload(() =>
  import('@/components/bots/SidebarBotGroupsSection').then((module) => ({
    default: module.SidebarBotGroupsSection
  }))
)

export const SidebarBotsSection = lazyWithPreload(() =>
  import('@/components/bots/SidebarBotsSection').then((module) => ({
    default: module.SidebarBotsSection
  }))
)

export const AgentDashboardSidebarHost = lazyWithPreload(
  () => import('../dashboard/sidebar/AgentDashboardSidebarHost')
)
