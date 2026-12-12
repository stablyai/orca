import { escapeWindowsDeviceName } from '../../../../shared/browser/downloads/browser-download-filename'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { sanitizeWorktreeFolderPrefix } from './worktree-name-sanitization'

export type WorktreeFolderPrefixSettings = Partial<
  Pick<GlobalSettings, 'worktreeFolderPrefix' | 'worktreeFolderPrefixCustom'>
>

/** The folder leaf for a sanitized workspace name: `<prefix>-<name>`, or the name alone. */
export function resolveWorktreeFolderLeaf(
  sanitizedName: string,
  repoName: string,
  settings: WorktreeFolderPrefixSettings,
  gitPlatform: NodeJS.Platform
): string {
  const raw =
    settings.worktreeFolderPrefix === 'project-name'
      ? repoName
      : settings.worktreeFolderPrefix === 'custom'
        ? (settings.worktreeFolderPrefixCustom ?? '')
        : ''
  const prefix = sanitizeWorktreeFolderPrefix(raw)
  // Why: a dotted prefix like `con.txt` makes the joined leaf a Windows device name.
  return prefix ? escapeWindowsDeviceName(`${prefix}-${sanitizedName}`, gitPlatform) : sanitizedName
}
