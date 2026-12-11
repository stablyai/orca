import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'

export const SidebarActivityBody = lazyWithRetry(() =>
  import('./sidebar-activity-body').then((module) => ({
    default: module.SidebarActivityBody
  }))
)
export const LocalGitToolchainScanBanner = lazyWithRetry(() =>
  import('../repo/toolchain/LocalGitToolchainScanBanner').then((module) => ({
    default: module.LocalGitToolchainScanBanner
  }))
)
export const SeveredTerminalDaemonBanner = lazyWithRetry(() =>
  import('../maintenance/terminal-daemon/SeveredTerminalDaemonBanner').then((module) => ({
    default: module.SeveredTerminalDaemonBanner
  }))
)
export const StalledTerminalDaemonBanner = lazyWithRetry(() =>
  import('../maintenance/terminal-daemon/StalledTerminalDaemonBanner').then((module) => ({
    default: module.StalledTerminalDaemonBanner
  }))
)
export const WslSidebarAskSlot = lazyWithRetry(() =>
  import('../wsl-move/WslSidebarAskSlot').then((module) => ({
    default: module.WslSidebarAskSlot
  }))
)
export const WorktreeCardsIntroNotice = lazyWithRetry(() =>
  import('./workspace-card/template/WorktreeCardsIntroNotice').then((module) => ({
    default: module.WorktreeCardsIntroNotice
  }))
)
export const SidebarBotsSection = lazyWithRetry(() =>
  import('@/components/bots/SidebarBotsSection').then((module) => ({
    default: module.SidebarBotsSection
  }))
)
export const AgentDashboardSidebarHost = lazyWithRetry(
  () => import('../dashboard/sidebar/AgentDashboardSidebarHost')
)
