import type { HttpLinkSourceOwner } from '@/lib/browser/navigation/http-link-routing'
import { parseExecutionHostId } from '../../../../shared/execution-host/execution-host'

/** Names the workspace a link belongs to, on the link or an ancestor; its owner resolves from it. */
export const LINK_WORKTREE_ATTRIBUTE = 'data-orca-link-worktree-id'
/** Set by surfaces that already resolved their link owner, such as the markdown preview. */
export const LINK_OWNER_ATTRIBUTE = 'data-orca-link-owner'
/** Marks a control that opens a URL from onClick, so right-click offers the link menu. */
export const EXTERNAL_URL_ATTRIBUTE = 'data-orca-external-url'

export function encodeLinkSourceOwner(owner: HttpLinkSourceOwner): string {
  return JSON.stringify(owner)
}

function readString(record: object, key: string): string | null {
  const value: unknown = Reflect.get(record, key)
  return typeof value === 'string' && value.length > 0 ? value : null
}

/** Anything malformed decodes as unknown, which link routing refuses. */
export function decodeLinkSourceOwner(value: string): HttpLinkSourceOwner {
  let parsed: unknown
  try {
    parsed = JSON.parse(value)
  } catch {
    return { kind: 'unknown' }
  }
  if (typeof parsed !== 'object' || parsed === null) {
    return { kind: 'unknown' }
  }
  const kind = readString(parsed, 'kind')
  const runtimeEnvironmentId = readString(parsed, 'runtimeEnvironmentId')
  const connectionId = readString(parsed, 'connectionId')
  if (kind === 'local') {
    return { kind: 'local' }
  }
  if (kind === 'ssh' && connectionId) {
    return { kind: 'ssh', connectionId }
  }
  if (kind === 'runtime' && runtimeEnvironmentId) {
    const executionHostId = parseExecutionHostId(readString(parsed, 'executionHostId'))?.id
    return executionHostId
      ? { kind: 'runtime', runtimeEnvironmentId, executionHostId }
      : { kind: 'runtime', runtimeEnvironmentId }
  }
  return { kind: 'unknown' }
}
