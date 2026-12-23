import { readBots } from '@/lib/bot-catalog-snapshot'
import { selectBotsEnabled } from '@/lib/bots-enabled'
import { selectRightSidebarOwnerWorktreeId } from '@/lib/workspace/creation/worktree-creation-surface'
import { isTabWindow } from '@/lib/workspace/ownership/window-ownership-identity'
import { resolveWorkspaceAgent } from '../../../../../shared/bots/workspace-agent-resolution'
import type { AppState } from '../../types'

/** Resolve at the action, even if React has not rendered a workspace switch yet. */
export function rightSidebarBotId(state: AppState): string | null {
  if (isTabWindow() || !selectBotsEnabled(state)) {
    return null
  }
  return (
    resolveWorkspaceAgent(readBots(), selectRightSidebarOwnerWorktreeId(state))?.agent.id ?? null
  )
}

const CLOSED_KEY = 'orca.bots.panelClosed'

export function readClosedBotPanels(): Set<string> {
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem(CLOSED_KEY) ?? '[]')
    return new Set(Array.isArray(stored) ? stored.filter((id) => typeof id === 'string') : [])
  } catch {
    return new Set()
  }
}

export function rememberBotPanelClosed(botId: string, closed: boolean): void {
  const ids = readClosedBotPanels()
  if (ids.has(botId) === closed) {
    return
  }
  if (closed) {
    ids.add(botId)
  } else {
    ids.delete(botId)
  }
  try {
    window.localStorage.setItem(CLOSED_KEY, JSON.stringify([...ids]))
  } catch {}
}
