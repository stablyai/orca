import React from 'react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import type { BotWindowClaim } from '../../../../shared/window-ownership/window-claims'

const BotShortcutModel = lazyWithRetry(() =>
  import('@/components/bots/BotShortcutModel').then((module) => ({
    default: module.BotShortcutModel
  }))
)

export function SidebarBotShortcuts({
  botsShown,
  botScoped,
  standalone = false,
  tabScoped,
  scopedClaims,
  onOpenBot
}: {
  botsShown: boolean
  botScoped: boolean
  standalone?: boolean
  tabScoped?: boolean
  scopedClaims?: readonly BotWindowClaim[]
  onOpenBot: () => void
}): React.JSX.Element | null {
  return botsShown || botScoped ? (
    <React.Suspense fallback={null}>
      <BotShortcutModel
        windowScoped={botScoped}
        standalone={standalone}
        tabScoped={tabScoped}
        scopedClaims={scopedClaims}
        onOpenBot={onOpenBot}
      />
    </React.Suspense>
  ) : null
}
