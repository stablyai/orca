import type { HttpLinkSourceOwner } from '@/lib/browser/navigation/http-link-routing'
import {
  repositoryRootHref,
  resolveMarkdownLinkTarget
} from '@/lib/editor/markdown/markdown-internal-links'
import { runtimePathExists } from '@/runtime/files/metadata/runtime-file-metadata-client'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/rpc/targets/runtime-client-target'
import { markdownWikiImageHref } from '../markdown-wiki-images'
import {
  resolveServedSshRuntimeChannel,
  type ServedSshRuntimeChannelState
} from './markdown-ssh-served-channel'

/** Points `/docs/a.md` at the repository's file, as GitHub does; without one it stays a path on the host's disk. */
export async function preferRepositoryRootHref(
  href: string,
  source: {
    sourceFilePath: string
    sourceOwner: HttpLinkSourceOwner
    worktreeId: string | null
    worktreeRoot: string | null
  },
  getState: () => ServedSshRuntimeChannelState
): Promise<string> {
  const { sourceFilePath, sourceOwner: owner, worktreeId, worktreeRoot } = source
  const wikiHref = markdownWikiImageHref(href)
  const fallback = wikiHref ? `./${wikiHref}` : href
  const rootHref = repositoryRootHref(
    wikiHref && !wikiHref.startsWith('./') ? `/${wikiHref}` : href,
    sourceFilePath,
    worktreeRoot
  )
  const target = rootHref && resolveMarkdownLinkTarget(rootHref, sourceFilePath, worktreeRoot)
  if (!rootHref || !target || !('absolutePath' in target) || owner.kind === 'unknown') {
    return fallback
  }
  const host =
    owner.kind === 'ssh'
      ? resolveServedSshRuntimeChannel(
          getState(),
          owner.connectionId,
          worktreeId,
          worktreeRoot,
          target.absolutePath
        )
      : {
          runtimeEnvironmentId: owner.kind === 'runtime' ? owner.runtimeEnvironmentId : null,
          worktreeId,
          worktreePath: worktreeRoot
        }
  if (!host) {
    return fallback
  }
  const exists = await runtimePathExists(
    {
      target: runtimeTargetForOwnerEnvironment(host.runtimeEnvironmentId),
      worktreeId: host.worktreeId,
      worktreePath: host.worktreePath
    },
    target.absolutePath
  ).catch(() => false)
  return exists ? rootHref : fallback
}
