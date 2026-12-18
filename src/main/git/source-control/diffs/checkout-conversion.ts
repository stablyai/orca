import { BoundedMap } from '../../../../shared/collections/bounded-map'
import {
  type GitRuntimeOptions,
  gitReadOptionsForWorktree
} from '../../command-runner/git-runtime-options'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { gitReportedPath } from '../git-pathspec'
import {
  attributesReadFromTree,
  readAttributeFilesStamp
} from '../input-stamps/gitattributes-stamp-paths'
import { readStampedGitConfig } from '../input-stamps/stamped-git-config'
import {
  canProveUnchangedByStamp,
  readWorktreeHeadAndIndexStamp,
  type WorktreeDiffStamp
} from '../input-stamps/worktree-diff-stamp'

const MAX_REMEMBERED_DECISIONS = 1024
const CONFIG_CONVERSION_KEYS = '^(core\\.(autocrlf|eol)|filter\\..*\\.(smudge|process))$'
// Git is asked for every path, so an attribute file that lives only in the index counts too.
const CHECKOUT_ATTRS = ['filter', 'ident', 'eol', 'text', 'crlf', 'working-tree-encoding'] as const

export type CheckoutConversion = {
  /** Git may rewrite the path's bytes on checkout, so its stored side is read through `--filters`. */
  applies: boolean
  /** A configured filter command shapes the bytes, which no stamp can cover. */
  external: boolean
  /** The inputs that decided `applies`; null where the host cannot stamp them. */
  stamp: WorktreeDiffStamp | null
}

type ConversionConfig = {
  /** Filter driver names with a non-empty smudge or process command. */
  drivers: ReadonlySet<string>
  /** The effective values: the last one Git lists wins. */
  autocrlf: string | undefined
  eol: string | undefined
}

type Decision = { driver: string | undefined; builtIn: boolean }

// Convert without caching: the safe answer whenever the inputs cannot be read.
const UNPROVEN: CheckoutConversion = { applies: true, external: true, stamp: null }
const rememberedDecisions = new BoundedMap<string, { stamp: string; decision: Decision }>({
  maxEntries: MAX_REMEMBERED_DECISIONS
})

/**
 * Whether checkout rewrites a path. Git reports the path's effective attributes; this only adds what
 * cannot be asked of `check-attr`, the configured filter commands and `core.autocrlf`.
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
    const stamped = await readStampedGitConfig(worktreePath, options)
    const [config, attributes, headIndex] = await Promise.all([
      stamped ? configOf(stamped) : configFromGit(worktreePath, options),
      readAttributeFilesStamp(worktreePath, [filePath], stamped?.attributeFiles ?? [], options),
      readWorktreeHeadAndIndexStamp(worktreePath, options)
    ])
    // `GIT_ATTR_SOURCE` and `attr.tree` read the attributes from a tree that no file stamp covers.
    const provable =
      stamped !== null &&
      !attributesReadFromTree(stamped) &&
      attributes !== null &&
      headIndex !== null
    const inputs = JSON.stringify([
      headIndex?.value ?? null,
      attributes?.value ?? null,
      [...config.drivers].sort(),
      config.autocrlf ?? null,
      config.eol ?? null
    ])
    // HEAD and the index are stamped because attributes can come from the index.
    const stamp: WorktreeDiffStamp | null =
      provable && attributes && headIndex
        ? {
            value: inputs,
            newestTimestampMs: Math.max(attributes.newestTimestampMs, headIndex.newestTimestampMs),
            capturedAtMs: Math.min(attributes.capturedAtMs, headIndex.capturedAtMs)
          }
        : null
    const gitPath = gitReportedPath(filePath, worktreePath, options)
    const key = `${worktreePath}\0${gitPath}`
    const remembered = rememberedDecisions.get(key)
    let decision = provable && remembered?.stamp === inputs ? remembered.decision : undefined
    if (!decision) {
      decision = await askGitCheckoutAttrs(worktreePath, gitPath, options)
      // Why: a racy stamp could match again after the attribute file changes within its bucket.
      if (stamp && canProveUnchangedByStamp(stamp)) {
        rememberedDecisions.set(key, { stamp: inputs, decision })
      }
    }
    const external = decision.driver !== undefined && config.drivers.has(decision.driver)
    return {
      applies: external || convertsLineEndings(config) || decision.builtIn,
      external,
      stamp
    }
  } catch {
    // A failed lookup must not let raw bytes be cached as final.
    return UNPROVEN
  }
}

async function askGitCheckoutAttrs(
  worktreePath: string,
  gitPath: string,
  options: GitRuntimeOptions
): Promise<Decision> {
  const { stdout } = await gitExecFileAsync(
    ['check-attr', '-z', ...CHECKOUT_ATTRS, '--', gitPath],
    gitReadOptionsForWorktree(worktreePath, options)
  )
  const attrs = checkoutAttributes(stdout)
  return {
    driver: attrs.get('filter'),
    builtIn: CHECKOUT_ATTRS.some((name) => name !== 'filter' && isActive(attrs.get(name)))
  }
}

/** Every attribute of the one path, from `git check-attr -z` output (`<path>\0<attr>\0<value>\0`). */
function checkoutAttributes(stdout: string): Map<string, string> {
  const attrs = new Map<string, string>()
  const fields = stdout.split('\0')
  for (let index = 0; index + 2 < fields.length; index += 3) {
    attrs.set(fields[index + 1]!, fields[index + 2]!)
  }
  return attrs
}

function isActive(value: string | undefined): boolean {
  return value !== undefined && value !== 'unspecified' && value !== 'unset'
}

function configOf(
  stamped: NonNullable<Awaited<ReturnType<typeof readStampedGitConfig>>>
): ConversionConfig {
  return {
    drivers: stamped.checkoutFilterDrivers,
    autocrlf: stamped.values.get('core.autocrlf'),
    eol: stamped.values.get('core.eol')
  }
}

// WSL Git reads the distro's files, so the host cannot stamp them; Git answers instead.
async function configFromGit(
  worktreePath: string,
  options: GitRuntimeOptions
): Promise<ConversionConfig> {
  const readOptions = gitReadOptionsForWorktree(worktreePath, options)
  const { stdout } = await gitExecFileAsync(
    ['config', '--get-regexp', '-z', CONFIG_CONVERSION_KEYS],
    readOptions
  ).catch((error: unknown) => {
    if (exitCodeOf(error) === 1) {
      return { stdout: '' }
    }
    throw error
  })
  const entries = configEntries(stdout)
  const last = (key: string) => entries.findLast(([name]) => name === key)?.[1]
  return {
    drivers: new Set(
      entries
        .filter(([key, value]) => value.trim() !== '' && key.startsWith('filter.'))
        .map(([key]) => key.slice('filter.'.length, key.lastIndexOf('.')))
    ),
    autocrlf: last('core.autocrlf'),
    eol: last('core.eol')
  }
}

/** `core.autocrlf=input` only normalizes on add, but treating every setting as converting stays safe. */
function convertsLineEndings(config: ConversionConfig): boolean {
  return (
    config.eol !== undefined ||
    (config.autocrlf !== undefined && !/^(?:false|no|off|0)$/i.test(config.autocrlf.trim()))
  )
}

/** Entries of `git config --get-regexp -z` output (`<key>\n<value>\0`). */
function configEntries(stdout: string): [string, string][] {
  return stdout
    .split('\0')
    .filter((entry) => entry !== '')
    .map(configEntry)
}

function configEntry(entry: string): [string, string] {
  // A bare key prints without the newline an explicit empty value keeps, and reads as `true`.
  const newline = entry.indexOf('\n')
  return newline === -1 ? [entry, 'true'] : [entry.slice(0, newline), entry.slice(newline + 1)]
}

function exitCodeOf(error: unknown): unknown {
  return typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
}
