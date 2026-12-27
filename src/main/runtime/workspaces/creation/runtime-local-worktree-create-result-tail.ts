import type { CreateWorktreeResult } from '#shared/worktree/create-types'

type CreateResultTail = Pick<
  CreateWorktreeResult,
  | 'staleBase'
  | 'baseFallback'
  | 'localBaseRefRefresh'
  | 'localBaseRefUpdateSuggestion'
  | 'startupTerminal'
>

export function runtimeLocalWorktreeCreateResultTail(input: {
  staleBase?: CreateWorktreeResult['staleBase']
  baseFallback?: CreateWorktreeResult['baseFallback']
  localBaseRefRefresh?: CreateWorktreeResult['localBaseRefRefresh']
  localBaseRefUpdateSuggestion?: CreateWorktreeResult['localBaseRefUpdateSuggestion']
  didSpawnStartup: boolean
  startupTerminalHandle?: string | null
  startupTerminalTabId?: string | null
  startupTerminalPaneKey?: string | null
  startupTerminalPtyId?: string | null
}): CreateResultTail {
  return {
    ...(input.staleBase ? { staleBase: input.staleBase } : {}),
    ...(input.baseFallback ? { baseFallback: input.baseFallback } : {}),
    ...(input.localBaseRefRefresh ? { localBaseRefRefresh: input.localBaseRefRefresh } : {}),
    ...(input.localBaseRefUpdateSuggestion
      ? { localBaseRefUpdateSuggestion: input.localBaseRefUpdateSuggestion }
      : {}),
    ...(input.didSpawnStartup && input.startupTerminalHandle
      ? {
          startupTerminal: {
            spawned: true,
            handle: input.startupTerminalHandle,
            ...(input.startupTerminalTabId ? { tabId: input.startupTerminalTabId } : {}),
            ...(input.startupTerminalPaneKey ? { paneKey: input.startupTerminalPaneKey } : {}),
            ...(input.startupTerminalPtyId ? { ptyId: input.startupTerminalPtyId } : {}),
            surface: 'background' as const
          }
        }
      : {})
  }
}
