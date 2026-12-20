import { isCatalogWslUnavailable } from '../../../shared/plugins/catalog/plugin-catalog-git-error'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  compareAppVersions,
  isValidAppVersion
} from '../../../shared/app-lifecycle/identity/app-version'
import { isSafePluginGitRef } from '../../../shared/plugins/installation/plugin-git-install-input'
import {
  isAllowedPluginGitUrl,
  PLUGIN_COMMIT_PATTERN
} from '../../../shared/plugins/installation/plugin-install-lockfile'
import {
  pluginGitConfigArgs,
  pluginGitListRefsArgs,
  pluginGitRemoteHeadArgs,
  pluginGitResolveRefArgs
} from '../../../shared/plugins/installation/plugin-git-arguments'
import type {
  PluginGitResolution,
  PluginGitSourceResolution
} from '../../../shared/plugins/installation/plugin-git-resolution'
import { GitCommandTimeoutError } from '../../../shared/git/commands/git-command-timeout'
import { pluginGitRuntime, withPluginGitRuntime } from './plugin-git-runtime'
import { runPluginGit, removePluginGitTemp } from './plugin-git-exec'
import { PLUGIN_GIT_LS_REMOTE_TEMP_PREFIX } from './plugin-git-temp-sweep'

const SHA1_COMMIT_PATTERN = /^[0-9a-f]{40}$/

type RemoteRefs = { tags: Map<string, string>; branches: Map<string, string> }

/** Commit per tag (peeled `^{}` lines win over annotated tag objects) and per branch. */
export function parsePluginGitRemoteRefs(output: string): RemoteRefs {
  const tags = new Map<string, string>()
  const branches = new Map<string, string>()
  const peeled = new Set<string>()
  for (const line of output.split('\n')) {
    const [sha, name] = line.trim().split('\t')
    if (!sha || !name || !SHA1_COMMIT_PATTERN.test(sha)) {
      continue
    }
    if (name.startsWith('refs/heads/')) {
      branches.set(name.slice('refs/heads/'.length), sha)
    } else if (name.startsWith('refs/tags/')) {
      const isPeeled = name.endsWith('^{}')
      const tag = name.slice('refs/tags/'.length, isPeeled ? -3 : undefined)
      if (isPeeled || !peeled.has(tag)) {
        tags.set(tag, sha)
      }
      if (isPeeled) {
        peeled.add(tag)
      }
    }
  }
  return { tags, branches }
}

/** Newest `vX.Y.Z` / `X.Y.Z` tag; prereleases only when the repository has no stable tag. */
export function newestPluginVersionTag(tags: Iterable<string>): string | null {
  const versions = [...tags].filter(isValidAppVersion)
  const stable = versions.filter((tag) => !/-/.test(tag.replace(/\+.*$/, '')))
  const candidates = stable.length > 0 ? stable : versions
  return candidates.reduce<string | null>(
    (newest, tag) => (newest === null || compareAppVersions(tag, newest) > 0 ? tag : newest),
    null
  )
}

export function resolvePluginGitRefFromRemote(
  refs: RemoteRefs,
  ref: string
): PluginGitResolution | null {
  if (!ref) {
    const tag = newestPluginVersionTag(refs.tags.keys())
    return tag ? { kind: 'latest-tag', ref: tag, commit: refs.tags.get(tag)! } : null
  }
  const tag = shortRefName(ref, 'refs/tags/')
  const tagCommit = tag === null ? undefined : refs.tags.get(tag)
  if (tagCommit) {
    return { kind: 'tag', ref, commit: tagCommit }
  }
  const branch = shortRefName(ref, 'refs/heads/')
  const branchCommit = branch === null ? undefined : refs.branches.get(branch)
  return branchCommit ? { kind: 'branch', ref, commit: branchCommit } : null
}

/** A bare name may be a tag or a branch; a full ref names only its own namespace, so it settles
 *  which one wins when a branch and tag share a name. */
function shortRefName(ref: string, namespace: 'refs/tags/' | 'refs/heads/'): string | null {
  if (!ref.startsWith('refs/')) {
    return ref
  }
  return ref.startsWith(namespace) ? ref.slice(namespace.length) : null
}

/** Commit SHA from `pluginGitResolveRefArgs` output, or null when missing or ambiguous. */
export function parsePluginGitSingleRefCommit(output: string, ref: string): string | null {
  if (!ref) {
    for (const line of output.split('\n')) {
      const [sha, name] = line.trim().split('\t')
      if (name === 'HEAD' && sha && SHA1_COMMIT_PATTERN.test(sha)) {
        return sha
      }
    }
    return null
  }
  if (ref.startsWith('refs/')) {
    let direct: string | null = null
    for (const line of output.split('\n')) {
      const [sha, name] = line.trim().split('\t')
      if (!sha || !SHA1_COMMIT_PATTERN.test(sha)) {
        continue
      }
      if (name === `${ref}^{}`) {
        return sha
      }
      if (name === ref) {
        direct = sha
      }
    }
    return direct
  }
  const refs = parsePluginGitRemoteRefs(output)
  const branch = refs.branches.get(ref)
  const tag = refs.tags.get(ref)
  // Why null on both: let Git's own clone rules pick when a branch and tag share a name.
  if (branch && tag) {
    return null
  }
  return branch ?? tag ?? null
}

/** Resolves one ref to its commit SHA without cloning; null lets callers fall back to a full fetch. */
export async function resolvePluginGitRefCommit(input: {
  url: string
  ref: string
}): Promise<string | null> {
  const ref = input.ref.trim()
  if (!isAllowedPluginGitUrl(input.url)) {
    return null
  }
  if (SHA1_COMMIT_PATTERN.test(ref)) {
    return ref
  }
  if (PLUGIN_COMMIT_PATTERN.test(ref)) {
    return null
  }
  return withPluginGitRuntime(async () => {
    const temporaryRoot = await mkdtemp(join(tmpdir(), PLUGIN_GIT_LS_REMOTE_TEMP_PREFIX))
    try {
      const output = await runPluginGit(
        [
          ...pluginGitConfigArgs(
            pluginGitRuntime().wslDistro ? '/dev/null' : join(temporaryRoot, 'no-hooks')
          ),
          ...pluginGitResolveRefArgs(input.url, ref)
        ],
        temporaryRoot
      )
      return parsePluginGitSingleRefCommit(output, ref)
    } catch (error) {
      // Do not fall back to a full clone against the same timed-out remote or during shutdown abort.
      if (
        isCatalogWslUnavailable(error) ||
        error instanceof GitCommandTimeoutError ||
        (error instanceof Error && error.name === 'AbortError')
      ) {
        throw error
      }
      return null
    } finally {
      await removePluginGitTemp(temporaryRoot)
    }
  })
}

/**
 * Pins what the install dialog shows to an exact commit before anything downloads. An empty ref
 * means the newest version tag, or the default branch's current commit when there is none.
 */
export async function resolvePluginGitSource(input: {
  url: string
  ref: string
}): Promise<PluginGitSourceResolution> {
  const ref = input.ref.trim()
  if (!isAllowedPluginGitUrl(input.url) || (ref && !isSafePluginGitRef(ref))) {
    return { ok: false, reason: 'unreachable', error: 'invalid plugin Git source' }
  }
  if (SHA1_COMMIT_PATTERN.test(ref)) {
    return { ok: true, url: input.url, kind: 'commit', ref, commit: ref }
  }
  return withPluginGitRuntime<PluginGitSourceResolution>(async () => {
    const temporaryRoot = await mkdtemp(join(tmpdir(), PLUGIN_GIT_LS_REMOTE_TEMP_PREFIX))
    // Why the same -c policy as the download: ls-remote also follows insteadOf rewrites.
    const listRemote = (args: string[]): Promise<string> =>
      runPluginGit(
        [
          ...pluginGitConfigArgs(
            pluginGitRuntime().wslDistro ? '/dev/null' : join(temporaryRoot, 'no-hooks')
          ),
          ...args
        ],
        temporaryRoot
      )
    try {
      const refs = parsePluginGitRemoteRefs(await listRemote(pluginGitListRefsArgs(input.url)))
      const resolved = resolvePluginGitRefFromRemote(refs, ref)
      if (resolved) {
        return { ok: true, url: input.url, ...resolved }
      }
      if (ref) {
        return { ok: false, reason: 'ref-not-found', ref }
      }
      const head =
        (await listRemote(pluginGitRemoteHeadArgs(input.url))).split('\t')[0]?.trim() ?? ''
      if (!SHA1_COMMIT_PATTERN.test(head)) {
        return { ok: false, reason: 'unreachable', error: 'repository has no commits' }
      }
      return { ok: true, url: input.url, kind: 'default-branch', ref: head, commit: head }
    } finally {
      await removePluginGitTemp(temporaryRoot)
    }
  }).catch((error: unknown): PluginGitSourceResolution => {
    return {
      ok: false,
      reason: 'unreachable',
      error: error instanceof Error ? error.message : String(error)
    }
  })
}
