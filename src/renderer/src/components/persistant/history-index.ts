import { useMemo } from 'react'
import { useAppStoreEntry, useAppStoreFields } from '@/store/use-app-store-keys'
import { recordedWorkspaceOwner } from '@/lib/workspace/ownership/recorded-workspace-owner'
import { workspaceOwnerKeys } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import type { Book } from './memory'
import { identify } from './recognize'
import { ensureWork } from './observe'

export function useHistoryTitles(
  workspace: string | null | undefined,
  host: string | null | undefined
) {
  const tabs = useAppStoreEntry('unifiedTabsByWorktree', workspace ?? null)
  const fallback = useAppStoreFields(workspaceOwnerKeys, (s) =>
    workspace ? recordedWorkspaceOwner(s, workspace) : null
  )
  return useMemo(() => {
    if (!host || !workspace || !tabs) {
      return []
    }
    return tabs
      .filter(
        (tab) =>
          tab.worktreeId === workspace &&
          tab.contentType === 'agent-session' &&
          (tab.executionHostId ?? fallback) === host
      )
      .slice(-64)
      .map((tab) =>
        (tab.customLabel || tab.aiVaultTitle?.title || tab.generatedLabel || tab.label).slice(
          0,
          120
        )
      )
  }, [tabs, host, workspace, fallback])
}

// A title can seed a project/topic, never a decision, instruction or message body.
export function bootstrapHistory(data: Book, titles: readonly string[]) {
  for (const title of titles) {
    const { project, topic } = identify(title)
    if (!project || data.items.length >= 200) {
      continue
    }
    if (!topic && data.items.some((item) => item.project === project)) {
      continue
    }
    ensureWork(data, project, topic ?? '项目推进')
  }
}
