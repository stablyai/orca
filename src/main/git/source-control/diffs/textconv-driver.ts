import {
  IMAGE_AND_PDF_PREVIEW_MIME_TYPES,
  filePreviewExtension
} from '../../../../shared/file-preview/file-preview-kind'

import {
  type GitRuntimeOptions,
  gitReadOptionsForWorktree
} from '../../command-runner/git-runtime-options'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import type { GitDiffReadOptions } from './git-blob-read'
import { gitReportedPath } from '../git-pathspec'
import { readStampedGitConfig } from '../input-stamps/stamped-git-config'

/** Image/PDF diffs preview the stored bytes, so a diff driver must not replace them. */
export function isImageOrPdfPreviewPath(filePath: string): boolean {
  return !!IMAGE_AND_PDF_PREVIEW_MIME_TYPES[filePreviewExtension(filePath)]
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

export type DiffAttributes = { hasTextconv: boolean; storesUtf8: boolean }

const NO_DIFF_ATTRIBUTES: DiffAttributes = { hasTextconv: false, storesUtf8: false }

function hasNamedValue(value: string | undefined): boolean {
  return !!value && value !== 'set' && value !== 'unset' && value !== 'unspecified'
}

export async function readDiffAttributes(
  worktreePath: string,
  filePath: string,
  options: GitDiffReadOptions
): Promise<DiffAttributes> {
  if (options.signal?.aborted || isImageOrPdfPreviewPath(filePath)) {
    return NO_DIFF_ATTRIBUTES
  }
  if (options.previewEncoding !== 'gb18030') {
    return {
      hasTextconv: await hasTextconvDriver(worktreePath, filePath, options),
      storesUtf8: false
    }
  }
  const gitPath = gitReportedPath(filePath, worktreePath, options)
  const readOptions = gitReadOptionsForWorktree(worktreePath, options)
  try {
    const { stdout } = await gitExecFileAsync(
      ['check-attr', '-z', 'diff', 'working-tree-encoding', '--', gitPath],
      readOptions
    )
    // Each attribute contributes path, name and value in that order.
    const fields = stdout.split('\0')
    const driver = fields[2]
    const storesUtf8 = hasNamedValue(fields[5])
    if (!hasNamedValue(driver)) {
      return { hasTextconv: false, storesUtf8 }
    }
    const stampedConfig = await readStampedGitConfig(worktreePath, options)
    if (stampedConfig) {
      return { hasTextconv: stampedConfig.diffTextconvDrivers.has(driver), storesUtf8 }
    }
    // Missing textconv config must not hide the file's working-tree-encoding.
    const hasTextconv = await gitExecFileAsync(
      ['config', '--get', `diff.${driver}.textconv`],
      readOptions
    ).then(
      ({ stdout }) => stdout.trim() !== '',
      () => false
    )
    return { hasTextconv, storesUtf8 }
  } catch {
    return NO_DIFF_ATTRIBUTES
  }
}

export async function readBlobStoresUtf8(
  worktreePath: string,
  gitPath: string,
  treeish: string | undefined,
  options: GitDiffReadOptions
): Promise<boolean | undefined> {
  if (isImageOrPdfPreviewPath(gitPath)) {
    return false
  }
  try {
    const source = treeish === undefined ? '--cached' : `--source=${treeish}`
    const { stdout } = await gitExecFileAsync(
      ['check-attr', '-z', source, 'working-tree-encoding', '--', gitPath],
      gitReadOptionsForWorktree(worktreePath, options)
    )
    const value = stdout.split('\0')[2]
    // Git add can use a checkout rule before .gitattributes itself is staged.
    if (treeish === undefined && value === 'unspecified') {
      return undefined
    }
    return hasNamedValue(value)
  } catch {
    // Older Git lacks --source. Retain the checkout-based decoding on those hosts.
    return undefined
  }
}
