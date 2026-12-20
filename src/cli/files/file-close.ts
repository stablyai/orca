import { isSafeMobileRelativePath } from '../../main/runtime/files/mobile-file-kind'
import type {
  RuntimeMobileSessionClientTab,
  RuntimeMobileSessionFileTab,
  RuntimeMobileSessionMarkdownTab
} from '../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { RuntimeMobileSessionTabsResult } from '../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { getRequiredStringFlag } from '../arguments/flags'
import type { HandlerContext } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { resolveFilePath } from './file-open-path'
import { getFileWorktreeSelector } from './file-worktree-selector'

type ClosableFileTab = RuntimeMobileSessionFileTab | RuntimeMobileSessionMarkdownTab

export type MatchClosableFileTabsOptions = {
  diffOnly: boolean
  staged: boolean
}

export type FileCloseResult = {
  worktree: string
  relativePath: string
  mode: 'diff' | 'any'
  staged?: true
  closed: boolean
  closedCount: number
}

const WINDOWS_PATH_RE = /^[a-zA-Z]:[\\/]|^\\\\/

function normalizeRelativeFilePath(value: string): string {
  const slashNormalized = value.replace(/\\/g, '/')
  if (slashNormalized.startsWith('/') || /^[a-zA-Z]:\//.test(slashNormalized)) {
    return slashNormalized
  }
  return slashNormalized.replace(/^(?:\.\/)+/, '').replace(/\/+$/, '')
}

function relativePathsEqual(left: string, right: string, caseInsensitive: boolean): boolean {
  const normalizedLeft = normalizeRelativeFilePath(left)
  const normalizedRight = normalizeRelativeFilePath(right)
  return caseInsensitive
    ? normalizedLeft.toLowerCase() === normalizedRight.toLowerCase()
    : normalizedLeft === normalizedRight
}

export function matchClosableFileTabs(
  tabs: readonly RuntimeMobileSessionClientTab[],
  targetRelativePath: string,
  options: MatchClosableFileTabsOptions
): ClosableFileTab[] {
  const matched: ClosableFileTab[] = []
  for (const tab of tabs) {
    if (options.diffOnly) {
      if (tab.type !== 'file' || tab.mode !== 'diff') {
        continue
      }
      if (options.staged && tab.diffSource !== 'staged') {
        continue
      }
      const caseInsensitive = WINDOWS_PATH_RE.test(tab.filePath)
      if (relativePathsEqual(tab.relativePath, targetRelativePath, caseInsensitive)) {
        matched.push(tab)
      }
      continue
    }
    if (tab.type !== 'file' && tab.type !== 'markdown') {
      continue
    }
    const caseInsensitive = WINDOWS_PATH_RE.test(tab.filePath)
    const matchesDirect = relativePathsEqual(tab.relativePath, targetRelativePath, caseInsensitive)
    const matchesSource =
      tab.type === 'markdown' &&
      relativePathsEqual(tab.sourceRelativePath, targetRelativePath, caseInsensitive)
    if (matchesDirect || matchesSource) {
      matched.push(tab)
    }
  }
  return matched
}

function formatFileClose(result: FileCloseResult): string {
  if (!result.closed) {
    return result.mode === 'diff'
      ? `No open diff tab for ${result.relativePath}.`
      : `No open tab for ${result.relativePath}.`
  }
  return result.mode === 'diff'
    ? `Closed diff for ${result.relativePath}.`
    : `Closed ${result.relativePath}.`
}

export async function handleFileClose(ctx: HandlerContext): Promise<void> {
  const path = getRequiredStringFlag(ctx.flags, 'path')
  const staged = ctx.flags.get('staged') === true
  const diffOnly = ctx.flags.get('diff') === true || staged
  const force = ctx.flags.get('force') === true
  const worktree = await getFileWorktreeSelector(ctx)
  const resolvedPath = await resolveFilePath(ctx, worktree, path)
  const relativePath = normalizeRelativeFilePath(resolvedPath)
  if (!isSafeMobileRelativePath(relativePath)) {
    throw new RuntimeClientError('invalid_argument', 'Path must stay inside the selected worktree.')
  }

  const tabsRes = await ctx.client.call<RuntimeMobileSessionTabsResult>('session.tabs.list', {
    worktree
  })
  const matched = matchClosableFileTabs(tabsRes.result.tabs, relativePath, { diffOnly, staged })

  if (!force && matched.some((tab) => tab.isDirty === true)) {
    throw new RuntimeClientError(
      'unsaved_changes',
      'Tab has unsaved changes. Save first or pass --force to close anyway.'
    )
  }
  if (!force && matched.some((tab) => tab.isPinned === true)) {
    throw new RuntimeClientError('tab_pinned', 'Tab is pinned. Pass --force to close a pinned tab.')
  }

  const mode = diffOnly ? 'diff' : 'any'
  if (matched.length === 0) {
    const emptyResult: FileCloseResult = {
      worktree,
      relativePath,
      mode,
      ...(staged ? { staged: true } : {}),
      closed: false,
      closedCount: 0
    }
    printResult({ ...tabsRes, result: emptyResult }, ctx.json, formatFileClose)
    return
  }

  let closedCount = 0
  for (const tab of matched) {
    const closeRes = await ctx.client.call<{
      closed?: boolean
      refused?: boolean
      refusalReason?: string
    }>('session.tabs.close', {
      worktree,
      tabId: tab.id,
      reason: 'user',
      ...(force ? { force: true } : {})
    })
    if (closeRes.result.refused) {
      throw new RuntimeClientError(
        'file_close_refused',
        closeRes.result.refusalReason
          ? `Could not close ${relativePath}: ${closeRes.result.refusalReason}.`
          : `Could not close ${relativePath}.`
      )
    }
    if (closeRes.result.closed !== false) {
      closedCount += 1
    }
  }

  const closeSummary: FileCloseResult = {
    worktree,
    relativePath,
    mode,
    ...(staged ? { staged: true } : {}),
    closed: closedCount > 0,
    closedCount
  }
  printResult({ ...tabsRes, result: closeSummary }, ctx.json, formatFileClose)
}
