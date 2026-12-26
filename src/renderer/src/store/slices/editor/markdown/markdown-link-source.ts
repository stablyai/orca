import type { HttpLinkSourceOwner } from '@/lib/browser/navigation/http-link-routing'
import { getConnectionIdForFileFromState } from '@/lib/workspace/ownership/connection-owner-resolution'
import type { AppState } from '../../../types'
import type { EditorSlice } from '../types/editor-slice'

export type MarkdownLinkContext = Parameters<EditorSlice['activateMarkdownLink']>[1]

export type MarkdownLinkSource = {
  owner: HttpLinkSourceOwner
  /** The environment as recorded for the source; undefined when nothing recorded one. */
  runtimeEnvironmentId: string | null | undefined
}

/** Finds which host the clicked document belongs to; null when open copies of it disagree. */
export function resolveMarkdownLinkSource(
  state: AppState,
  ctx: MarkdownLinkContext
): MarkdownLinkSource | null {
  if (ctx.sourceOwner) {
    return {
      owner: ctx.sourceOwner,
      runtimeEnvironmentId:
        ctx.sourceOwner.kind === 'runtime' ? ctx.sourceOwner.runtimeEnvironmentId : null
    }
  }
  let runtimeEnvironmentId = ctx.runtimeEnvironmentId
  if (runtimeEnvironmentId === undefined) {
    const openCopyOwners = new Set(
      state.openFiles
        .filter(
          (file) => file.filePath === ctx.sourceFilePath && file.worktreeId === ctx.worktreeId
        )
        .map((file) => file.runtimeEnvironmentId?.trim() || null)
    )
    if (openCopyOwners.size > 1) {
      return null
    }
    runtimeEnvironmentId = [...openCopyOwners][0]
  }
  const runtimeOwnerId = runtimeEnvironmentId?.trim()
  return {
    owner: runtimeOwnerId
      ? { kind: 'runtime', runtimeEnvironmentId: runtimeOwnerId }
      : connectionOwner(getConnectionIdForFileFromState(state, ctx.worktreeId, ctx.sourceFilePath)),
    runtimeEnvironmentId
  }
}

function connectionOwner(connectionId: string | null | undefined): HttpLinkSourceOwner {
  if (connectionId === undefined) {
    return { kind: 'unknown' }
  }
  return connectionId === null ? { kind: 'local' } : { kind: 'ssh', connectionId }
}
