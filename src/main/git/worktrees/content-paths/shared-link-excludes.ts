import { lstat, mkdir, readFile, realpath, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { runKeyedSerializedOperation } from '../../../../shared/concurrency/keyed-serialized-operations'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { resolveWorktreeHostPath } from '../../../../shared/git/metadata/git-metadata-path'
import { durableWriteTempPath, writeFileDurable } from '../../../filesystem/durable-file-write'
import type { GitRuntimeOptions } from '../../command-runner/git-runtime-options'
import {
  checkDirectoriesIgnoredOutsideGitignore,
  checkIgnoredPaths
} from '../../source-control/ignores/check-ignored-paths'
import { findEnclosingGitDir } from '../../source-control/resolve-git-dir'
import { listWorktreesStrict } from '../catalog/worktree-listing'

/** Rule lines Orca owns in `info/exclude`, between two marker comments. */
export type ExcludeBlock = { start: string; end: string; pattern: RegExp }

export function excludeBlock(title: string): ExcludeBlock {
  const start = `# >>> Orca ${title} >>>`
  const end = `# <<< Orca ${title} <<<`
  // Only rule lines may sit between the markers, so a damaged block never swallows the user's own lines.
  const pattern = new RegExp(`^${start}\\r?\\n((?:!?/.*\\n)*)${end}(?:\\r?\\n|$)`, 'm')
  return { start, end, pattern }
}

const SHARED_LINKS = excludeBlock('shared directory links')

const updatesByCommonDir = new Map<string, Promise<void>>()

/** `name/` rules skip symlinks, so the link needs a rule without the slash; the negation keeps real directories visible. */
function toExcludeRules(link: string, directoryIgnored: boolean): string[] {
  const rule = toExcludeRule(link)
  return directoryIgnored ? [rule] : [rule, `!${rule}/`]
}

/** A rule that matches only `path`, from the repository root. */
export function toExcludeRule(path: string): string {
  return `/${path.replace(/[\\*?[\] ]/g, '\\$&')}`
}

export function fromExcludeRule(rule: string): string {
  return rule.replace(/^!?\/|\/$/g, '').replace(/\\(.)/g, '$1')
}

async function readExcludeFile(commonDir: string, block: ExcludeBlock) {
  const path = join(commonDir, 'info', 'exclude')
  try {
    // Refuse undecodable bytes: writing them back would corrupt the user's rules.
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
      await readFile(path)
    )
    return { path, text, rules: block.pattern.exec(text)?.[1].split(/\r?\n/).filter(Boolean) ?? [] }
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return { path, text: '', rules: [] }
    }
    throw error
  }
}

async function writeExcludeRules(
  { path, text }: { path: string; text: string },
  { start, end, pattern }: ExcludeBlock,
  rules: readonly string[]
): Promise<void> {
  const block = rules.length ? `${[start, ...rules, end].join('\n')}\n` : ''
  const separator = text && !text.endsWith('\n') ? '\n' : ''
  const next = pattern.test(text) ? text.replace(pattern, () => block) : text + separator + block
  // Replace the file a symlinked exclude points at, not the user's symlink.
  const target = await realpath(path).catch(() => path)
  const mode = await stat(target).then(
    (stats) => stats.mode & 0o777,
    () => undefined
  )
  await writeFileDurable(durableWriteTempPath(target), target, next, mode)
}

/** Rewrite one Orca-owned block, one update at a time per repository. */
export function updateExcludeBlock(
  commonDir: string,
  block: ExcludeBlock,
  update: (rules: string[]) => Promise<readonly string[]>
): Promise<void> {
  return runKeyedSerializedOperation(updatesByCommonDir, commonDir, async () => {
    const file = await readExcludeFile(commonDir, block)
    const rules = await update(file.rules)
    if (rules.join('\n') !== file.rules.join('\n')) {
      await mkdir(join(commonDir, 'info'), { recursive: true })
      await writeExcludeRules(file, block, rules)
    }
  })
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
        const file = await readExcludeFile(git.commonDir, SHARED_LINKS)
        await writeExcludeRules(file, SHARED_LINKS, [...new Set([...file.rules, ...added])])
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
      const file = await readExcludeFile(git.commonDir, SHARED_LINKS)
      if (file.rules.length === 0) {
        return
      }
      const checkouts = (
        await listWorktreesStrict(repoPath, {
          wslDistro: options.wslDistro,
          includeCreatePreparations: true
        })
      )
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
        await writeExcludeRules(file, SHARED_LINKS, rules)
      }
    })
  } catch (error) {
    console.warn('[shared-link-excludes] Failed to remove unused rules:', error)
  }
}
