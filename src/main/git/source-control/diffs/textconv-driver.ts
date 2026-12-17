import {
  IMAGE_AND_PDF_PREVIEW_MIME_TYPES,
  filePreviewExtension
} from '../../../../shared/file-preview/file-preview-kind'

import {
  type GitRuntimeOptions,
  gitReadOptionsForWorktree
} from '../../command-runner/git-runtime-options'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { gitReportedPath } from '../git-pathspec'
import { readStampedGitConfig } from '../input-stamps/stamped-git-config'

/** Image/PDF diffs preview the stored bytes, so a diff driver must not replace them. */
export function isImageOrPdfPreviewPath(filePath: string): boolean {
  return !!IMAGE_AND_PDF_PREVIEW_MIME_TYPES[filePreviewExtension(filePath)]
}

/** The name the path's `diff=<driver>` sets when it has a `textconv` command; null otherwise, never rejects. */
export async function findTextconvDriver(
  worktreePath: string,
  filePath: string,
  options: GitRuntimeOptions = {}
): Promise<string | null> {
  if (options.signal?.aborted || isImageOrPdfPreviewPath(filePath)) {
    return null
  }
  const gitPath = gitReportedPath(filePath, worktreePath, options)
  const readOptions = gitReadOptionsForWorktree(worktreePath, options)
  try {
    // If effective Git config defines no `diff.<driver>.textconv`, no path can match a textconv driver.
    const stampedConfig = await readStampedGitConfig(worktreePath, options)
    if (stampedConfig && stampedConfig.diffTextconvDrivers.size === 0) {
      return null
    }
    const { stdout } = await gitExecFileAsync(
      ['check-attr', '-z', 'diff', '--', gitPath],
      readOptions
    )
    // -z output is `<path>\0diff\0<value>\0`; set/unset/unspecified name no driver.
    const driver = stdout.split('\0')[2]
    if (!driver || driver === 'set' || driver === 'unset' || driver === 'unspecified') {
      return null
    }
    if (stampedConfig) {
      return stampedConfig.diffTextconvDrivers.has(driver) ? driver : null
    }
    // `git config --get` exits 1 when the driver has no textconv.
    const { stdout: textconv } = await gitExecFileAsync(
      ['config', '--get', `diff.${driver}.textconv`],
      readOptions
    )
    return textconv.trim() !== '' ? driver : null
  } catch {
    return null
  }
}
