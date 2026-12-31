import { openMarkdownExternalUrl } from '@/lib/editor/markdown/markdown-external-url-open'
import { tryOpenRemoteSourceOwnerLinkLocally } from '@/lib/files/os-open/remote-mapped-local-open'
import { resolveMarkdownLinkTarget } from '@/lib/editor/markdown/markdown-internal-links'
import {
  createMarkdownFileOpenRequest,
  preferRepositoryRootHref
} from '@/lib/editor/markdown/link-routing/markdown-repository-root-link'
import type { EditorSlice } from '../types/editor-slice'
import type { AppStoreGet, AppStoreSet } from '../../../types'
import {
  openOutsideFileLink,
  openRemoteHostFileLink,
  openWorktreeFileLink,
  type MarkdownFileLinkClick
} from './markdown-link-file-open'
import { resolveMarkdownLinkSource } from './markdown-link-source'

export function createMarkdownLinkAction(
  _set: AppStoreSet,
  get: AppStoreGet
): {
  /** `clickOrder` is taken at the click, so one that waited for this chunk never beats a newer open. */
  activateMarkdownLink: (
    clickOrder: number,
    ...args: Parameters<EditorSlice['activateMarkdownLink']>
  ) => ReturnType<EditorSlice['activateMarkdownLink']>
} {
  return {
    activateMarkdownLink: async (clickOrder, rawHref, ctx) => {
      const stateAtClick = get()
      const source = resolveMarkdownLinkSource(stateAtClick, ctx)
      if (!source || !rawHref || source.owner.kind === 'unknown') {
        return
      }
      const { owner } = source
      const beginFileOpen = createMarkdownFileOpenRequest(clickOrder)
      const href = await preferRepositoryRootHref(
        rawHref,
        { ...ctx, sourceOwner: owner },
        get,
        beginFileOpen
      )
      const target = resolveMarkdownLinkTarget(href, ctx.sourceFilePath, ctx.worktreeRoot)
      if (!target || target.kind === 'anchor') {
        return
      }
      if (target.kind === 'external') {
        openMarkdownExternalUrl(target.url, {
          state: stateAtClick,
          worktreeId: ctx.worktreeId,
          sourceOwner: owner
        })
        return
      }

      const isCurrent = beginFileOpen()
      if (!isCurrent()) {
        return
      }
      if (
        await tryOpenRemoteSourceOwnerLinkLocally({
          settings: stateAtClick.settings,
          sourceOwner: owner,
          remotePath: target.absolutePath,
          line: target.line ?? null,
          column: target.column ?? null,
          isCurrent
        })
      ) {
        return
      }
      const click: MarkdownFileLinkClick = { get, ctx, source, target, isCurrent }
      const isOutsideWorktree = target.kind === 'file' && target.relativePath === undefined
      if (owner.kind === 'ssh' || (owner.kind === 'runtime' && isOutsideWorktree)) {
        await openRemoteHostFileLink(click, owner)
      } else if (isOutsideWorktree) {
        await openOutsideFileLink(click, stateAtClick)
      } else {
        await openWorktreeFileLink(click)
      }
    }
  }
}
