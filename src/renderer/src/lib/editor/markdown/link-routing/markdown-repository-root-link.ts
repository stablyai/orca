import type { HttpLinkSourceOwner } from '@/lib/browser/navigation/http-link-routing'
import {
  repositoryRootHref,
  resolveMarkdownLinkTarget,
  type MarkdownLinkTarget
} from '@/lib/editor/markdown/markdown-internal-links'
import { beginLinkOpenRequest, takeLinkOpenOrder } from '@/lib/links/link-open-request'
import { runtimePathExists } from '@/runtime/files/metadata/runtime-file-metadata-client'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/rpc/targets/runtime-client-target'
import {
  resolveServedSshRuntimeChannel,
  type ServedSshRuntimeChannelState
} from './markdown-ssh-served-channel'

// Reserve the click's order now, but supersede older opens only once we know it's a file.
export function createMarkdownFileOpenRequest(order = takeLinkOpenOrder()): () => () => boolean {
  let request: (() => boolean) | undefined
  return () => {
    request ??= beginLinkOpenRequest(order)
    return request
  }
}

/** Points `/docs/a.md` at the repository's file, as GitHub does; without one it stays a path on the host's disk. */
export async function preferRepositoryRootHref(
  href: string,
  source: {
    sourceFilePath: string
    sourceOwner: HttpLinkSourceOwner
    worktreeId: string | null
    worktreeRoot: string | null
  },
  getState: () => ServedSshRuntimeChannelState,
  onLookup?: (target: Extract<MarkdownLinkTarget, { absolutePath: string }>) => void
): Promise<string> {
  const { sourceFilePath, sourceOwner: owner, worktreeId, worktreeRoot } = source
  const rootHref = repositoryRootHref(href, sourceFilePath, worktreeRoot)
  const target = rootHref && resolveMarkdownLinkTarget(rootHref, sourceFilePath, worktreeRoot)
  if (!rootHref || !target || !('absolutePath' in target) || owner.kind === 'unknown') {
    return href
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
    return href
  }
  onLookup?.(target)
  const exists = await runtimePathExists(
    {
      target: runtimeTargetForOwnerEnvironment(host.runtimeEnvironmentId),
      worktreeId: host.worktreeId,
      worktreePath: host.worktreePath
    },
    target.absolutePath
  ).catch(() => false)
  return exists ? rootHref : href
}
