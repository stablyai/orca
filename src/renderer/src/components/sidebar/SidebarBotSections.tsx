import React from 'react'
import { lazyWithPreload, lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import type { BotWindowClaim } from '../../../../shared/window-ownership/window-claims'

export const MainSidebarBotsSection = lazyWithPreload(() =>
  import('@/components/bots/SidebarBotsSectionGate').then((module) => ({
    default: module.SidebarBotsSectionGate
  }))
)

export const SidebarBotsSection = lazyWithPreload(() =>
  import('@/components/bots/SidebarBotsSection').then((module) => ({
    default: module.SidebarBotsSection
  }))
)
const BotShortcutModel = lazyWithRetry(() =>
  import('@/components/bots/BotShortcutModel').then((module) => ({
    default: module.BotShortcutModel
  }))
)

export function SidebarBotShortcuts({
  botsShown,
  botScoped,
  tabScoped,
  scopedClaims,
  onOpenBot
}: {
  botsShown: boolean
  botScoped: boolean
  tabScoped?: boolean
  scopedClaims?: readonly BotWindowClaim[]
  onOpenBot: () => void
}): React.JSX.Element | null {
  return botsShown || botScoped ? (
    <React.Suspense fallback={null}>
      <BotShortcutModel
        windowScoped={botScoped}
        tabScoped={tabScoped}
        scopedClaims={scopedClaims}
        onOpenBot={onOpenBot}
      />
    </React.Suspense>
  ) : null
}
