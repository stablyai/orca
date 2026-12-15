import React from 'react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { SidebarBotsSplit } from './SidebarBotsSplit'

const SidebarBotsSection = lazyWithRetry(() =>
  import('@/components/bots/SidebarBotsSection').then((module) => ({
    default: module.SidebarBotsSection
  }))
)
const BotShortcutModel = lazyWithRetry(() =>
  import('@/components/bots/BotShortcutModel').then((module) => ({
    default: module.BotShortcutModel
  }))
)

export function SidebarBotSection({
  onOpenBot,
  windowScoped = false,
  projectsCollapsed = false,
  projectsFirst = false
}: {
  onOpenBot: () => void
  windowScoped?: boolean
  projectsCollapsed?: boolean
  projectsFirst?: boolean
}): React.JSX.Element {
  const content = (
    <React.Suspense fallback={null}>
      <SidebarBotsSection
        windowScoped={windowScoped}
        onOpenBot={onOpenBot}
        reorderable={!windowScoped}
      />
    </React.Suspense>
  )
  return windowScoped ? (
    content
  ) : (
    <SidebarBotsSplit projectsCollapsed={projectsCollapsed} projectsFirst={projectsFirst}>
      {content}
    </SidebarBotsSplit>
  )
}

export function SidebarBotShortcuts({
  botsShown,
  botScoped,
  onOpenBot
}: {
  botsShown: boolean
  botScoped: boolean
  onOpenBot: () => void
}): React.JSX.Element | null {
  return botsShown || botScoped ? (
    <React.Suspense fallback={null}>
      <BotShortcutModel windowScoped={botScoped} onOpenBot={onOpenBot} />
    </React.Suspense>
  ) : null
}
