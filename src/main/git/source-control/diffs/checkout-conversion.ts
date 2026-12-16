import { BoundedMap } from '../../../../shared/collections/bounded-map'
import {
  type GitRuntimeOptions,
  gitReadOptionsForWorktree
} from '../../command-runner/git-runtime-options'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { gitReportedPath } from '../git-pathspec'
import { readAttributeFilesStamp } from '../input-stamps/gitattributes-stamp-paths'
import { readStampedGitConfig } from '../input-stamps/stamped-git-config'
import type { WorktreeDiffStamp } from '../input-stamps/worktree-diff-stamp'

const MAX_REMEMBERED_DRIVERS = 1024
const CONFIG_CONVERSION_KEYS = '^(core\\.(autocrlf|eol)|filter\\..*\\.(smudge|process))$'
// Asked per path only where the host cannot stamp the config and attribute files.
const PROBED_ATTRS = ['filter', 'text', 'crlf', 'eol', 'ident', 'working-tree-encoding'] as const

export type CheckoutConversion = {
  /** Git may rewrite the path's bytes on checkout, so its stored side is read through `--filters`. */
  applies: boolean
  /** A configured filter command shapes the bytes, which no stamp can cover. */
  external: boolean
  /** The attribute files that can select a conversion; null where the host cannot stamp them. */
  stamp: WorktreeDiffStamp | null
}

// Convert without caching: the safe answer whenever the inputs cannot be read.
const UNPROVEN: CheckoutConversion = { applies: true, external: true, stamp: null }
const rememberedDrivers = new BoundedMap<string, { stamp: string; driver: string | undefined }>({
  maxEntries: MAX_REMEMBERED_DRIVERS
})

/**
 * Whether checkout rewrites a path: a filter driver, or a built-in conversion that config or attributes
 * enable. Git is left to decide whenever an input may exist; this only rules out repositories without any.
 */
export async function readCheckoutConversion(
  worktreePath: string,
  filePath: string,
  options: GitRuntimeOptions = {}
): Promise<CheckoutConversion> {
  if (options.signal?.aborted) {
    return { applies: false, external: false, stamp: null }
  }
  try {
    const config = await readStampedGitConfig(worktreePath, options)
    if (!config) {
      return await conversionFromGit(worktreePath, filePath, options)
    }
    // A bare repository reads its attributes from a tree that no file stamp covers.
    if (config.values.has('attr.tree')) {
      return UNPROVEN
    }
    const attributes = await readAttributeFilesStamp(
      worktreePath,
      [filePath],
      config.attributeFiles,
      options
    )
    if (!attributes) {
      return UNPROVEN
    }
    if (attributes.newestTimestampMs === Number.NEGATIVE_INFINITY) {
      // No attribute file exists, so no path can select a driver and only config can convert.
      return {
        applies: convertsLineEndings(
          config.values.get('core.autocrlf'),
          config.values.has('core.eol')
        ),
        external: false,
        stamp: attributes
      }
    }
    // Attribute files exist, so Git decides; only a selected driver runs a command no stamp can cover.
    const driver =
      config.checkoutFilterDrivers.size > 0
        ? await selectedFilterDriver(worktreePath, filePath, options, attributes)
        : undefined
    return {
      applies: true,
      external: driver !== undefined && config.checkoutFilterDrivers.has(driver),
      stamp: attributes
    }
  } catch {
    // A failed lookup must not let raw bytes be cached as final.
    return UNPROVEN
  }
}

async function selectedFilterDriver(
  worktreePath: string,
  filePath: string,
  options: GitRuntimeOptions,
  attributes: WorktreeDiffStamp
): Promise<string | undefined> {
  const gitPath = gitReportedPath(filePath, worktreePath, options)
  const key = `${worktreePath}\0${gitPath}`
  const remembered = rememberedDrivers.get(key)
  // The same attribute files select the same driver.
  if (remembered?.stamp === attributes.value) {
    return remembered.driver
  }
  const { stdout } = await gitExecFileAsync(
    ['check-attr', '-z', 'filter', '--', gitPath],
    gitReadOptionsForWorktree(worktreePath, options)
  )
  const driver = attributeValue(stdout, 'filter')
  rememberedDrivers.set(key, { stamp: attributes.value, driver })
  return driver
}

// WSL Git reads the distro's files, so the host cannot stamp them; Git answers for the path instead.
async function conversionFromGit(
  worktreePath: string,
  filePath: string,
  options: GitRuntimeOptions
): Promise<CheckoutConversion> {
  const readOptions = gitReadOptionsForWorktree(worktreePath, options)
  const [config, attrs] = await Promise.all([
    gitExecFileAsync(['config', '--get-regexp', '-z', CONFIG_CONVERSION_KEYS], readOptions).catch(
      (error: unknown) => {
        if (exitCodeOf(error) === 1) {
          return null
        }
        throw error
      }
    ),
    gitExecFileAsync(
      ['check-attr', '-z', ...PROBED_ATTRS, '--', gitReportedPath(filePath, worktreePath, options)],
      readOptions
    )
  ])
  const entries = config ? configEntries(config.stdout) : []
  const drivers = new Set(
    entries
      .filter(([, value]) => value.trim() !== '')
      .map(([key]) => key.slice('filter.'.length, key.lastIndexOf('.')))
  )
  const driver = attributeValue(attrs.stdout, 'filter')
  return {
    applies:
      convertsLineEndings(
        entries.find(([key]) => key === 'core.autocrlf')?.[1],
        entries.some(([key]) => key === 'core.eol')
      ) || PROBED_ATTRS.some((name) => isActive(attributeValue(attrs.stdout, name))),
    external: driver !== undefined && drivers.has(driver),
    stamp: null
  }
}

/** `core.autocrlf=input` only normalizes on add, but treating every setting as converting stays safe. */
function convertsLineEndings(autocrlf: string | undefined, hasEol: boolean): boolean {
  return hasEol || (autocrlf !== undefined && !/^(?:false|no|off|0)$/i.test(autocrlf.trim()))
}

function isActive(value: string | undefined): boolean {
  return value !== undefined && value !== 'unspecified' && value !== 'unset'
}

/** One value from `git check-attr -z` output, which repeats `<path>\0<attr>\0<value>\0` per attribute. */
function attributeValue(stdout: string, name: string): string | undefined {
  const fields = stdout.split('\0')
  for (let index = 0; index + 2 < fields.length; index += 3) {
    if (fields[index + 1] === name) {
      return fields[index + 2]
    }
  }
  return undefined
}

/** Entries of `git config --get-regexp -z` output (`<key>\n<value>\0`). */
function configEntries(stdout: string): [string, string][] {
  return stdout.split('\0').flatMap((entry) => {
    const newline = entry.indexOf('\n')
    return newline === -1 ? [] : [[entry.slice(0, newline), entry.slice(newline + 1)]]
  })
}

function exitCodeOf(error: unknown): unknown {
  return typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
}
