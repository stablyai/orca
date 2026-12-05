import { useMemo } from 'react'
import { useAppStore } from '@/store'
import {
  createNativeChatComposerWorkspaceSelector,
  type NativeChatComposerWorkspaceTarget
} from './native-chat-composer-workspace'

export function useNativeChatComposerWorkspaceSelector(
  terminalTabId: string,
  structuredTransport?: NativeChatComposerWorkspaceTarget,
  pendingCreationId?: string
) {
  const { worktreeId, runtimeEnvironmentId } = structuredTransport ?? {}
  const creationId = pendingCreationId ?? structuredTransport?.pendingCreationId
  const hasTransport = structuredTransport !== undefined
  return useMemo(
    () =>
      createNativeChatComposerWorkspaceSelector(
        terminalTabId,
        hasTransport
          ? { worktreeId, runtimeEnvironmentId: runtimeEnvironmentId ?? null }
          : undefined,
        creationId
      ),
    [terminalTabId, worktreeId, runtimeEnvironmentId, hasTransport, creationId]
  )
}

export function useNativeChatComposerRepo(
  tabId: string,
  target?: NativeChatComposerWorkspaceTarget
) {
  const workspace = useNativeChatComposerWorkspaceSelector(tabId, target)
  return useAppStore((state) => workspace(state).repo)
}
