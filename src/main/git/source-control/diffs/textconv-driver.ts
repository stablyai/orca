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

/** Whether the path's `filter=<driver>` runs a smudge or process command, so checkout changes its bytes. */
export async function hasCheckoutFilter(
  worktreePath: string,
  filePath: string,
  options: GitRuntimeOptions = {}
): Promise<boolean> {
  if (options.signal?.aborted || isImageOrPdfPreviewPath(filePath)) {
    return false
  }
  const gitPath = gitReportedPath(filePath, worktreePath, options)
  const readOptions = gitReadOptionsForWorktree(worktreePath, options)
  try {
    // No checkout filter in effective config means no path can select one.
    const stampedConfig = await readStampedGitConfig(worktreePath, options)
    if (stampedConfig && stampedConfig.checkoutFilterDrivers.size === 0) {
      return false
    }
    const { stdout } = await gitExecFileAsync(
      ['check-attr', '-z', 'filter', '--', gitPath],
      readOptions
    )
    const driver = stdout.split('\0')[2]
    if (!driver) {
      return false
    }
    // `set`, `unset` and `unspecified` can also be literal driver names, so configured names decide.
    if (stampedConfig) {
      return stampedConfig.checkoutFilterDrivers.has(driver)
    }
    // `git config --get` exits 1 for a missing key, so each command is asked separately.
    const smudge = await readConfigValue(
      ['config', '--get', `filter.${driver}.smudge`],
      readOptions
    )
    if (smudge !== '') {
      return true
    }
    return (
      (await readConfigValue(['config', '--get', `filter.${driver}.process`], readOptions)) !== ''
    )
  } catch {
    return false
  }
}

async function readConfigValue(
  args: readonly string[],
  readOptions: ReturnType<typeof gitReadOptionsForWorktree>
): Promise<string> {
  try {
    return (await gitExecFileAsync([...args], readOptions)).stdout.trim()
  } catch {
    return ''
  }
}

/** Whether the path's `diff=<driver>` sets `textconv`; never rejects. */
export async function hasTextconvDriver(
  worktreePath: string,
  filePath: string,
  options: GitRuntimeOptions = {}
): Promise<boolean> {
  if (options.signal?.aborted || isImageOrPdfPreviewPath(filePath)) {
    return false
  }
  const gitPath = gitReportedPath(filePath, worktreePath, options)
  const readOptions = gitReadOptionsForWorktree(worktreePath, options)
  try {
    // If effective Git config defines no `diff.<driver>.textconv`, no path can match a textconv driver.
    const stampedConfig = await readStampedGitConfig(worktreePath, options)
    if (stampedConfig && stampedConfig.diffTextconvDrivers.size === 0) {
      return false
    }
    const { stdout } = await gitExecFileAsync(
      ['check-attr', '-z', 'diff', '--', gitPath],
      readOptions
    )
    // -z output is `<path>\0diff\0<value>\0`; set/unset/unspecified name no driver.
    const driver = stdout.split('\0')[2]
    if (!driver || driver === 'set' || driver === 'unset' || driver === 'unspecified') {
      return false
    }
    if (stampedConfig) {
      return stampedConfig.diffTextconvDrivers.has(driver)
    }
    // `git config --get` exits 1 when the driver has no textconv.
    const { stdout: textconv } = await gitExecFileAsync(
      ['config', '--get', `diff.${driver}.textconv`],
      readOptions
    )
    return textconv.trim() !== ''
  } catch {
    return false
  }
}
