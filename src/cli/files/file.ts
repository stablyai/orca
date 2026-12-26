import { getFileOpenPosition } from './file-open-position'
import type { GitStatusEntry } from '../../shared/git/status/git-status-types'
import { isRuntimePathAbsolute } from '../../shared/file-access/cross-platform-path'
import { stagedRenameSource } from '../../shared/git/status/git-status-staged-rename-source'
import type { RuntimeFileOpenResult } from '../../shared/file-access/runtime-editor-file-open'
import type { RuntimeNavigationTarget } from '../../shared/remote-runtime/session-graph/runtime-navigation'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { getOptionalStringFlag, getRequiredStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { readFileChanges } from './file-change-entries'
import { callFileOpen } from './file-open-call'
import {
  resolveAbsoluteFileOpenWithoutCwdWorktree,
  resolveFileOpenTarget,
  type FileOpenTarget
} from './file-open-absolute-worktree'
import {
  formatOpenChangedResult,
  type FileOpenRecord,
  type OpenChangedMode
} from './file-open-changed-format'
import {
  getOptionalWorktreeSelector,
  resolveCurrentWorktreeSelector
} from '../workspace-selection/workspace-selector'

async function getFileWorktreeSelector({ flags, cwd, client }: HandlerContext): Promise<string> {
  const worktree = flags.get('worktree')
  if (flags.has('worktree') && (typeof worktree !== 'string' || worktree.length === 0)) {
    throw new RuntimeClientError('invalid_argument', 'Missing value for --worktree.')
  }
  const explicit = await getOptionalWorktreeSelector(flags, 'worktree', cwd, client)
  if (explicit) {
    return explicit
  }
  if (client.isRemote) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Remote file commands require --worktree because the client cwd cannot identify a server worktree.'
    )
  }
  return await resolveCurrentWorktreeSelector(cwd, client)
}

async function resolveFileOpenOrDiffTarget(
  ctx: HandlerContext,
  path: string
): Promise<FileOpenTarget> {
  const explicit = ctx.flags.has('worktree')
  if (!explicit && !ctx.client.isRemote && isRuntimePathAbsolute(path)) {
    let worktree: string
    try {
      worktree = await getFileWorktreeSelector(ctx)
    } catch (error) {
      // Only the cwd miss skips ahead. A later show failure keeps its own error.
      if (error instanceof RuntimeClientError && error.code === 'selector_not_found') {
        return resolveAbsoluteFileOpenWithoutCwdWorktree(ctx, path)
      }
      throw error
    }
    return resolveFileOpenTarget(ctx, worktree, path, false)
  }
  const worktree = await getFileWorktreeSelector(ctx)
  return resolveFileOpenTarget(ctx, worktree, path, explicit)
}

function getOpenChangedMode(flags: Map<string, string | boolean>): OpenChangedMode {
  const value = flags.get('mode')
  if (flags.has('mode') && (typeof value !== 'string' || value.length === 0)) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Missing value for --mode. Use edit, diff, or both.'
    )
  }
  const mode = getOptionalStringFlag(flags, 'mode') ?? 'diff'
  if (mode === 'edit' || mode === 'diff' || mode === 'both') {
    return mode
  }
  throw new RuntimeClientError('invalid_argument', 'Invalid --mode. Use edit, diff, or both.')
}

// caller leaves views unchanged; --focus moves only the host window, preserving paired viewers.
function getFileOpenNavigation(flags: Map<string, string | boolean>): RuntimeNavigationTarget {
  return flags.get('focus') === true ? 'all' : 'caller'
}

function canOpenEntryForEdit(entry: GitStatusEntry): string | null {
  if (entry.status === 'deleted') {
    return 'deleted file has no edit target'
  }
  if (entry.conflictStatus === 'unresolved') {
    return 'unresolved conflict may not have a single editable file'
  }
  return null
}

async function openFileEdit(
  ctx: HandlerContext,
  worktree: string,
  path: string,
  navigation: RuntimeNavigationTarget
): Promise<FileOpenRecord> {
  const result = await callFileOpen(ctx, 'files.open', {
    worktree,
    relativePath: path,
    navigation
  })
  return {
    path,
    mode: 'edit',
    opened: result.result.opened,
    kind: result.result.kind,
    ...(result.result.opened ? {} : { skipped: true, reason: `${result.result.kind} file` })
  }
}

async function openFileDiff(
  ctx: HandlerContext,
  worktree: string,
  path: string,
  staged: boolean,
  navigation: RuntimeNavigationTarget,
  oldPath: string | undefined
): Promise<FileOpenRecord> {
  const result = await callFileOpen(ctx, 'files.openDiff', {
    worktree,
    relativePath: path,
    staged,
    navigation,
    oldPath
  })
  return {
    path,
    mode: 'diff',
    staged,
    opened: result.result.opened,
    kind: result.result.kind,
    ...(result.result.opened ? {} : { skipped: true, reason: `${result.result.kind} file` })
  }
}

// Without the rename source a headless staged diff renders as an addition; the lookup is best-effort.
async function readStagedRenameSource(
  ctx: HandlerContext,
  worktree: string,
  relativePath: string
): Promise<string | undefined> {
  try {
    const { status } = await readFileChanges(ctx.client, worktree)
    const targetPath = relativePath.replace(/\\/g, '/')
    return stagedRenameSource(
      status.result.entries.find((entry) => entry.area === 'staged' && entry.path === targetPath)
    )
  } catch {
    return undefined
  }
}

// A declined single-file open must exit unsuccessfully even when the RPC succeeded.
function requireOpened(result: RuntimeFileOpenResult, target: string): void {
  if (!result.opened) {
    throw new RuntimeClientError(
      'file_not_opened',
      `Did not open ${target}: the Orca app declined this ${result.kind} file.`,
      { nextSteps: ['Update the Orca app, which opens every file type the File Explorer does.'] }
    )
  }
}

function formatFileOpen(result: RuntimeFileOpenResult): string {
  return `Opened ${result.relativePath}.`
}

function formatFileDiff(result: RuntimeFileOpenResult): string {
  return `Opened diff for ${result.relativePath}.`
}

export const FILE_HANDLERS: Record<string, CommandHandler> = {
  'file open': async (ctx) => {
    const path = getRequiredStringFlag(ctx.flags, 'path')
    const position = getFileOpenPosition(ctx.flags)
    const target = await resolveFileOpenOrDiffTarget(ctx, path)
    const result = await callFileOpen(ctx, 'files.open', {
      worktree: target.worktree,
      relativePath: target.relativePath,
      navigation: getFileOpenNavigation(ctx.flags),
      ...position
    })
    requireOpened(result.result, target.relativePath)
    printResult(result, ctx.json, formatFileOpen)
  },
  'file diff': async (ctx) => {
    const path = getRequiredStringFlag(ctx.flags, 'path')
    const staged = ctx.flags.get('staged') === true
    const target = await resolveFileOpenOrDiffTarget(ctx, path)
    const oldPath = staged
      ? await readStagedRenameSource(ctx, target.worktree, target.relativePath)
      : undefined
    const result = await callFileOpen(ctx, 'files.openDiff', {
      worktree: target.worktree,
      relativePath: target.relativePath,
      staged,
      navigation: getFileOpenNavigation(ctx.flags),
      oldPath,
      matchTrackedLetterCase: true
    })
    requireOpened(result.result, `diff for ${target.relativePath}`)
    printResult(result, ctx.json, formatFileDiff)
  },
  'file open-changed': async (ctx) => {
    const mode = getOpenChangedMode(ctx.flags)
    const selector = await getFileWorktreeSelector(ctx)
    const { worktree, status } = await readFileChanges(ctx.client, selector)
    const opened: FileOpenRecord[] = []
    const skipped: FileOpenRecord[] = []
    const openedEditPaths = new Set<string>()
    // Apply focus to the first successful open only.
    let navigation = getFileOpenNavigation(ctx.flags)
    const openWithFocusOnce = async (
      open: () => Promise<FileOpenRecord>
    ): Promise<FileOpenRecord> => {
      const record = await open()
      if (record.opened) {
        navigation = 'caller'
      }
      return record
    }

    for (const entry of status.result.entries) {
      if (mode === 'edit' || mode === 'both') {
        const editSkipReason = canOpenEntryForEdit(entry)
        if (editSkipReason) {
          skipped.push({
            path: entry.path,
            mode: 'edit',
            opened: false,
            skipped: true,
            reason: editSkipReason
          })
        } else if (!openedEditPaths.has(entry.path)) {
          openedEditPaths.add(entry.path)
          const record = await openWithFocusOnce(() =>
            openFileEdit(ctx, worktree, entry.path, navigation)
          )
          const records = record.opened ? opened : skipped
          records.push(record)
        }
      }

      if (mode === 'diff' || mode === 'both') {
        const staged = entry.area === 'staged'
        if (entry.conflictStatus === 'unresolved') {
          skipped.push({
            path: entry.path,
            mode: 'diff',
            staged,
            opened: false,
            skipped: true,
            reason: 'unresolved conflict may not have a single diff target'
          })
        } else {
          const record = await openWithFocusOnce(() =>
            openFileDiff(ctx, worktree, entry.path, staged, navigation, stagedRenameSource(entry))
          )
          const records = record.opened ? opened : skipped
          records.push(record)
        }
      }
    }

    printResult(
      {
        ...status,
        result: {
          worktree: selector,
          mode,
          opened,
          skipped,
          totalChanged: status.result.entries.length
        }
      },
      ctx.json,
      formatOpenChangedResult
    )
  }
}
