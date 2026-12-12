import { useBotForChatTab, useBotForWorkspace } from '@/components/bots/bot-workspace'
import { selectFocusedChatTab } from '@/lib/focused-chat-workers'
import { structuredAgentSessionOwnerForTab } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { useAppStore } from '@/store'
import type { PluginThemeRegistration } from '../../../../shared/plugins/artifacts/plugin-theme-artifact'
import type { PluginAppThemeContext } from '../../../../shared/plugins/appearance/plugin-app-theme-rules'

export function resolveContextualAppTheme(
  anchor: PluginThemeRegistration,
  themes: readonly PluginThemeRegistration[],
  contexts: readonly PluginAppThemeContext[]
): PluginThemeRegistration {
  const configuration = anchor.contextRules
  if (!configuration) {
    return anchor
  }
  for (const context of contexts) {
    const id = configuration.rules.find(
      (rule) =>
        rule.context.kind === context.kind &&
        rule.context.hostId === context.hostId &&
        rule.context.id === context.id
    )?.theme
    const theme = contextualVariant(anchor, themes, id)
    if (theme) {
      return theme
    }
  }
  return contextualVariant(anchor, themes, configuration.fallback) ?? anchor
}

function contextualVariant(
  anchor: PluginThemeRegistration,
  themes: readonly PluginThemeRegistration[],
  id: string | undefined
): PluginThemeRegistration | undefined {
  return id
    ? themes.find(
        (entry) => entry.id === `plugin:${anchor.pluginKey}/${id}` && entry.base === anchor.base
      )
    : undefined
}

export function useContextualAppTheme(
  anchor: PluginThemeRegistration | null,
  themes: readonly PluginThemeRegistration[]
): PluginThemeRegistration | null {
  const enabled = Boolean(anchor?.contextRules)
  const workspace = useAppStore((state) =>
    enabled && state.activeView === 'terminal' ? state.activeWorktreeId : null
  )
  const chat = useAppStore((state) =>
    enabled && state.activeView === 'terminal'
      ? selectFocusedChatTab(state, state.activeWorktreeId)
      : null
  )
  const host = useAppStore((state) =>
    chat
      ? structuredAgentSessionOwnerForTab(state, chat)
      : workspace
        ? state.activeWorkspaceExecutionHostId
        : null
  )
  const chatBot = useBotForChatTab(chat?.worktreeId ?? null, host ?? undefined)
  const workspaceBot = useBotForWorkspace(chat ? null : workspace, host ?? undefined)
  const bot = chatBot ?? workspaceBot
  if (!anchor?.contextRules) {
    return anchor
  }
  const contexts: PluginAppThemeContext[] = []
  if (chat && host) {
    contexts.push({ kind: 'chat', hostId: host, id: chat.entityId })
  }
  if (bot) {
    contexts.push({ kind: 'bot', hostId: bot.hostId, id: bot.id })
  }
  return resolveContextualAppTheme(anchor, themes, contexts)
}
