import { lstat, mkdir, readFile, realpath, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { resolveWorktreeHostPath } from '#shared/git/metadata/git-metadata-path'
import { durableWriteTempPath, writeFileDurable } from '../../../filesystem/durable-file-write'
import type { GitRuntimeOptions } from '../../command-runner/git-runtime-options'
import {
  checkDirectoriesIgnoredOutsideGitignore,
  checkIgnoredPaths
} from '../../source-control/ignores/check-ignored-paths'
import { findEnclosingGitDir } from '../../source-control/resolve-git-dir'
import { listWorktreesStrict } from '../catalog/worktree-listing'

const BLOCK_START = '# >>> Orca shared directory links >>>'
const BLOCK_END = '# <<< Orca shared directory links <<<'
// Only rule lines may sit between the markers, so a damaged block never swallows the user's own lines.
const BLOCK = new RegExp(`^${BLOCK_START}\\r?\\n((?:!?/.*\\r?\\n)*)${BLOCK_END}(?:\\r?\\n|$)`, 'm')

const updatesByCommonDir = new Map<string, Promise<void>>()

/** `name/` rules skip symlinks, so the link needs a rule without the slash; the negation keeps real directories visible. */
function toExcludeRules(link: string, directoryIgnored: boolean): string[] {
  const rule = `/${link.replace(/[\\*?[\] ]/g, '\\$&')}`
  return directoryIgnored ? [rule] : [rule, `!${rule}/`]
}

function fromExcludeRule(rule: string): string {
  return rule.replace(/^!?\/|\/$/g, '').replace(/\\(.)/g, '$1')
}

async function readExcludeFile(commonDir: string) {
  const path = join(commonDir, 'info', 'exclude')
  try {
    // Refuse undecodable bytes: writing them back would corrupt the user's rules.
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
      await readFile(path)
    )
    return { path, text, rules: BLOCK.exec(text)?.[1].split(/\r?\n/).filter(Boolean) ?? [] }
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return { path, text: '', rules: [] }
    }
    throw error
  }
}

async function writeExcludeRules(
  { path, text }: { path: string; text: string },
  rules: readonly string[]
): Promise<void> {
  const block = rules.length ? `${[BLOCK_START, ...rules, BLOCK_END].join('\n')}\n` : ''
  const separator = text && !text.endsWith('\n') ? '\n' : ''
  const next = BLOCK.test(text) ? text.replace(BLOCK, () => block) : text + separator + block
  // Replace the file a symlinked exclude points at, not the user's symlink.
  const target = await realpath(path).catch(() => path)
  const mode = await stat(target).then(
    (stats) => stats.mode & 0o777,
    () => undefined
  )
  await writeFileDurable(durableWriteTempPath(target), target, next, mode)
}

/** Keep `git add -A` from staging links to directories that Git already ignores in the primary checkout. */
export async function excludeSharedDirectoryLinks(
  repoPath: string,
  worktreePath: string,
  createdLinks: readonly string[],
  options: GitRuntimeOptions = {}
): Promise<void> {
  const links = createdLinks.filter((link) => !/[\r\n]/.test(link))
  if (links.length === 0) {
    return
  }
  try {
    const git = await findEnclosingGitDir(worktreePath, options)
    if (!git) {
      throw new Error(`No Git directory found for ${worktreePath}`)
    }
    await runKeyedSerializedOperation(updatesByCommonDir, git.commonDir, async () => {
      const alreadyIgnored = new Set(await checkIgnoredPaths(worktreePath, links, options))
      const unignored = links.filter((link) => !alreadyIgnored.has(link))
      const shared = await checkIgnoredPaths(repoPath, unignored, options)
      if (shared.length > 0) {
        await mkdir(join(git.commonDir, 'info'), { recursive: true })
        // Negating these too would override the user's own rule and expose the directory.
        const ignoredByUser = new Set(
          await checkDirectoriesIgnoredOutsideGitignore(repoPath, git.commonDir, shared, options)
        )
        const added = shared.flatMap((link) => toExcludeRules(link, ignoredByUser.has(link)))
        const file = await readExcludeFile(git.commonDir)
        await writeExcludeRules(file, [...new Set([...file.rules, ...added])])
      }
    })
  } catch (error) {
    console.warn('[shared-link-excludes] Failed to ignore shared directory links:', error)
  }
}

async function isLinkedInAnyCheckout(checkouts: readonly string[], link: string): Promise<boolean> {
  for (const checkout of checkouts) {
    try {
      if ((await lstat(join(checkout, link))).isSymbolicLink()) {
        return true
      }
    } catch (error) {
      if (!isDefinitiveAbsence(error)) {
        return true
      }
    }
  }
  return false
}

/** Drop Orca's rules once no linked worktree holds the link they were written for. */
export async function removeUnusedSharedLinkExcludes(
  repoPath: string,
  options: Pick<GitRuntimeOptions, 'wslDistro'> = {}
): Promise<void> {
  try {
    const git = await findEnclosingGitDir(repoPath, options)
    if (!git) {
      return
    }
    await runKeyedSerializedOperation(updatesByCommonDir, git.commonDir, async () => {
      const file = await readExcludeFile(git.commonDir)
      if (file.rules.length === 0) {
        return
      }
      const worktrees = await listWorktreesStrict(repoPath, {
        wslDistro: options.wslDistro,
        includeCreatePreparations: true,
        keepDistrosStopped: true
      })
      // One in a stopped distro may still use a rule; a later removal cleans up.
      if (worktrees.some((worktree) => worktree.uncheckedInWslDistro)) {
        return
      }
      const checkouts = worktrees
        .filter((worktree) => !worktree.isMainWorktree)
        .map(({ path }) => resolveWorktreeHostPath(path, options) ?? path)
      const used = new Set<string>()
      for (const link of new Set(file.rules.map(fromExcludeRule))) {
        if (await isLinkedInAnyCheckout(checkouts, link)) {
          used.add(link)
        }
      }
      const rules = file.rules.filter((rule) => used.has(fromExcludeRule(rule)))
      if (rules.length < file.rules.length) {
        await writeExcludeRules(file, rules)
      }
    })
  } catch (error) {
    console.warn('[shared-link-excludes] Failed to remove unused rules:', error)
  }
}
