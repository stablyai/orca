import { useMemo } from 'react'
import { useAppStore } from '@/store/index'
import { floatingWorkspaceTabCreationCommands } from './floating-workspace-tab-creation'

export function useFloatingTerminalCreateActions(markdownDirectory: string | null) {
  return useMemo(() => {
    const commands = floatingWorkspaceTabCreationCommands(
      useAppStore.getState,
      undefined,
      markdownDirectory
    )
    return {
      createFloatingTerminalTab: commands.newTerminalWithShell,
      createFloatingBrowserTab: commands.newBrowserTab,
      createFloatingMarkdownTab: commands.newFileTab,
      openFloatingMarkdownTab: commands.openFileTab
    }
  }, [markdownDirectory])
}

export type FloatingTerminalCreateActions = ReturnType<typeof useFloatingTerminalCreateActions>
