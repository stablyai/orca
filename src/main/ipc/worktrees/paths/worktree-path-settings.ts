import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { WorktreeFolderPrefixSettings } from './worktree-folder-prefix'

export type WorktreePathSettings = Pick<GlobalSettings, 'nestWorkspaces' | 'workspaceDir'> &
  WorktreeFolderPrefixSettings & {
    /** Mirror Windows-drive repo worktrees into this project runtime's WSL distro; omitted retains default placement. */
    wslMirrorDistro?: string
  }
