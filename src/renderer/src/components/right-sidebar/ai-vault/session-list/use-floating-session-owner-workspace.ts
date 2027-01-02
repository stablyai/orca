import { useEffect, useState } from 'react'
import { floatingWorkspaceToWorktree } from '#shared/workspace/identity/floating-workspace-worktree'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { selectFloatingWorkspaceEnabled } from '@/store/workspaces/floating/floating-workspace-panel-selector'
import type { FloatingSessionOwnerWorkspace } from '@/lib/agent-session/resume/history/ai-vault-session-resume'

/** The floating workspace as a session owner; null while it is off or its folder is unresolved. */
export function useFloatingSessionOwnerWorkspace(): FloatingSessionOwnerWorkspace | null {
  const enabled = useAppStoreFields(
    ['settings', 'floatingWorkspaceEnabledForWindow'],
    selectFloatingWorkspaceEnabled
  )
  const directory = useAppStoreKey('settings', (settings) => settings?.floatingTerminalCwd ?? '')
  const [resolved, setResolved] = useState<{
    directory: string
    workspace: FloatingSessionOwnerWorkspace | null
  } | null>(null)

  // The store's floatingWorkspacePath stays empty until the panel first opens.
  useEffect(() => {
    if (!enabled) {
      return
    }
    let cancelled = false
    void Promise.all([
      window.api.app.getFloatingTerminalCwd({ path: directory }),
      window.api.app.getFloatingMarkdownDirectory()
    ])
      .catch(() => [null, null])
      .then(([path, appFolder]) => {
        if (!cancelled) {
          setResolved({
            directory,
            workspace: path
              ? { ...floatingWorkspaceToWorktree(path), exactPathOnly: path !== appFolder }
              : null
          })
        }
      })
    return () => {
      cancelled = true
    }
  }, [directory, enabled])

  return enabled && resolved?.directory === directory ? resolved.workspace : null
}
