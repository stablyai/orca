import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { sanitizeWorktreeFolderPrefix } from './worktree-name-sanitization'

export type WorktreeFolderPrefixSettings = Partial<
  Pick<GlobalSettings, 'worktreeFolderPrefix' | 'worktreeFolderPrefixCustom'>
>

/** The `<prefix>-` new folder names start with, or '' when no prefix applies. */
export function resolveWorktreeFolderLeafPrefix(
  settings: WorktreeFolderPrefixSettings,
  repoName: string
): string {
  const raw =
    settings.worktreeFolderPrefix === 'project-name'
      ? repoName
      : settings.worktreeFolderPrefix === 'custom'
        ? (settings.worktreeFolderPrefixCustom ?? '')
        : ''
  const prefix = sanitizeWorktreeFolderPrefix(raw)
  return prefix ? `${prefix}-` : ''
}
