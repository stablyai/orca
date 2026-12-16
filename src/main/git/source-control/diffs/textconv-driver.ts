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

/** Attributes whose built-in checkout conversion rewrites bytes even without a filter driver. */
const BUILT_IN_CHECKOUT_ATTRS = ['ident', 'eol', 'working-tree-encoding'] as const

/**
 * Whether checkout rewrites the path's bytes: a configured smudge/process driver selected by
 * `filter`, or a built-in `ident`/`eol`/`working-tree-encoding` conversion. `text=auto` is
 * deliberately not probed, as it would make nearly every text read apply filters.
 */
export async function hasCheckoutConversion(
  worktreePath: string,
  filePath: string,
  options: GitRuntimeOptions = {}
): Promise<boolean> {
  if (options.signal?.aborted) {
    return false
  }
  const gitPath = gitReportedPath(filePath, worktreePath, options)
  const readOptions = gitReadOptionsForWorktree(worktreePath, options)
  try {
    const stampedConfig = await readStampedGitConfig(worktreePath, options)
    const { stdout } = await gitExecFileAsync(
      ['check-attr', '-z', 'filter', ...BUILT_IN_CHECKOUT_ATTRS, '--', gitPath],
      readOptions
    )
    const driver = checkoutAttr(stdout, 'filter')
    // `set`, `unset` and `unspecified` can also be literal driver names, so configured names decide.
    if (driver) {
      const configured = stampedConfig
        ? stampedConfig.checkoutFilterDrivers.has(driver)
        : await hasConfiguredCheckoutDriver(driver, readOptions)
      if (configured) {
        return true
      }
    }
    return BUILT_IN_CHECKOUT_ATTRS.some((name) => {
      const value = checkoutAttr(stdout, name)
      return value !== undefined && value !== 'unspecified' && value !== 'unset'
    })
  } catch {
    return false
  }
}

/** The value of one attribute in `git check-attr -z` output (`<path>\0<attr>\0<value>\0`). */
function checkoutAttr(stdout: string, name: string): string | undefined {
  const fields = stdout.split('\0')
  for (let index = 0; index + 2 < fields.length; index += 3) {
    if (fields[index + 1] === name) {
      return fields[index + 2]
    }
  }
  return undefined
}

async function hasConfiguredCheckoutDriver(
  driver: string,
  readOptions: ReturnType<typeof gitReadOptionsForWorktree>
): Promise<boolean> {
  // `git config --get` exits 1 for a missing key, so each command is asked separately.
  const smudge = await readConfigValue(['config', '--get', `filter.${driver}.smudge`], readOptions)
  if (smudge !== '') {
    return true
  }
  return (
    (await readConfigValue(['config', '--get', `filter.${driver}.process`], readOptions)) !== ''
  )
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
