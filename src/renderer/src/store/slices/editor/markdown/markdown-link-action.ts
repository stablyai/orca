import { openMarkdownExternalUrl } from '@/lib/editor/markdown/markdown-external-url-open'
import { resolveMarkdownLinkTarget } from '@/lib/editor/markdown/markdown-internal-links'
import { preferRepositoryRootHref } from '@/lib/editor/markdown/link-routing/markdown-repository-root-link'
import { beginLinkOpenRequest } from '@/lib/links/link-open-request'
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
      // A file click supersedes a pending item link before the repository lookup returns.
      let request: (() => boolean) | undefined
      const href = await preferRepositoryRootHref(
        rawHref,
        { ...ctx, sourceOwner: owner },
        get,
        () => {
          request = beginLinkOpenRequest(clickOrder)
        }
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

      const isCurrent = request ?? beginLinkOpenRequest(clickOrder)
      if (!isCurrent()) {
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
