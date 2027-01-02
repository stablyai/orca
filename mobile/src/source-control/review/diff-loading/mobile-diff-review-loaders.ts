import { mobileTaskFilePath } from '../../../files/session-documents/mobile-task-file-path'
import { buildMobileDiffLines } from '../diff-state/mobile-diff-lines'
import { playableMobileFileMedia } from '../../../files/media/mobile-file-media'
import { mobileDiffImageDataUri } from '../../../files/session-documents/mobile-diff-image-preview'
import {
  highlightMobileDiffLines,
  resolveMobileSyntaxLanguage
} from '../../../files/session-documents/mobile-file-syntax'
import {
  reviewBranchCompareRead,
  reviewBranchFileDiffRead,
  reviewCommitFileDiffRead,
  reviewFileDiffRead
} from './mobile-diff-review-operations'
import type { MobileReviewGitDiffResult } from './diff-review-reply-schema'
import type { MobileGitBranchCompareReply as MobileGitBranchCompareResult } from '../../branches/git-compare-reply-schema'
import {
  resolveMobileBranchBaseRefs,
  type MobileBaseRefReads,
  type MobileBranchCompareTarget
} from '../../branches/mobile-branch-base-ref'
import { isMobileGitUnavailable } from '../../changes/mobile-git-status'
import { refusedRpcMessageOrFallback } from '../../../transport/rpc/rpc-refusal-message'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../../transport/rpc/rpc-wire-types'
import type {
  MobileDiffReviewQueueItem,
  MobileDiffReviewSection
} from '../diff-state/mobile-diff-review-queue'
import type {
  MobileDiffReviewCommit,
  ReviewDiffState
} from '../diff-state/mobile-diff-review-screen-model'
import { translate } from '../../../i18n/mobile-i18n'

export type BranchCompareLoadResult = {
  result: MobileGitBranchCompareResult | null
  error?: string
}

// Hands back a compare already read for this base ref and head, or runs `read`.
export type MobileBranchCompareCache = (
  key: { baseRef: string; head: string },
  read: () => Promise<BranchCompareLoadResult>
) => Promise<BranchCompareLoadResult>

// Everything a file diff depends on, so it doubles as the diff's cache key.
export type MobileReviewDiffInput = {
  itemKey: string
  scope: MobileDiffReviewSection
  filePath: string
  oldPath: string | null
  deleted: boolean
  changedSinceStaged: boolean
  // Worktree diffs move with the files, so they are kept for the state status last gave this one.
  contentId: string | null
  baseRef: string | null
  baseOid: string | null
  headOid: string | null
  mergeBase: string | null
  commitOid: string | null
  parentOid: string | null
  ignoreTrimWhitespace: boolean
}

type PendingFileDiff = {
  reply: RpcResponse
  interpret: (reply: RpcResponse) => MobileReviewGitDiffResult
}

export async function loadMobileDiffReviewBranchCompare(
  client: RpcClient,
  worktreeId: string,
  compare: MobileBranchCompareTarget,
  options: {
    baseRefs: MobileBaseRefReads
    // Read once the base ref is known, so the compare base never waits on status. Null: no git status, so no compare.
    head: () => Promise<string | undefined | null>
    cache?: MobileBranchCompareCache
  }
): Promise<BranchCompareLoadResult> {
  try {
    const { compareBaseRef, missingReviewBaseFallback } = await resolveMobileBranchBaseRefs(
      options.baseRefs,
      compare
    )
    if (!compareBaseRef) {
      return { result: null }
    }
    const head = await options.head()
    if (head === null) {
      return { result: null }
    }
    const load = (baseRef: string) => {
      const read = () => readBranchCompare(client, worktreeId, baseRef)
      return head && options.cache ? options.cache({ baseRef, head }, read) : read()
    }
    const loaded = await load(compareBaseRef)
    return missingReviewBaseFallback && loaded.result?.summary.status === 'invalid-base'
      ? await load(missingReviewBaseFallback)
      : loaded
  } catch (err) {
    // A transport drop surfaces its own message verbatim; only a refusal falls back above.
    return {
      result: null,
      error:
        err instanceof Error
          ? err.message
          : translate(
              'session.diffReviewLoaders.committedChangesFailed',
              'Committed changes failed'
            )
    }
  }
}

async function readBranchCompare(
  client: RpcClient,
  worktreeId: string,
  baseRef: string
): Promise<BranchCompareLoadResult> {
  const reply = await reviewBranchCompareRead.request(client, {
    worktree: `id:${worktreeId}`,
    baseRef
  })
  // Inspect raw refusal to degrade capability gaps; acceptance policies do not carry code/message.
  if (!reply.ok && isMobileGitUnavailable(reply.error?.code, reply.error?.message)) {
    return { result: null }
  }
  try {
    return { result: reviewBranchCompareRead.interpret(reply) }
  } catch (error) {
    return {
      result: null,
      error: refusedRpcMessageOrFallback(
        error,
        translate(
          'session.diffReviewLoaders.committedChangesUnavailable',
          'Committed changes unavailable'
        )
      )
    }
  }
}

export function mobileReviewDiffInput(
  item: MobileDiffReviewQueueItem,
  context: {
    branchCompare: MobileGitBranchCompareResult | null
    commit: MobileDiffReviewCommit | null
    ignoreTrimWhitespace: boolean
  }
): MobileReviewDiffInput {
  const summary = item.scope === 'branch' ? context.branchCompare?.summary : undefined
  const commit = item.scope === 'commit' ? context.commit : null
  return {
    itemKey: item.key,
    scope: item.scope,
    filePath: item.filePath,
    oldPath: item.oldPath ?? null,
    deleted: item.status === 'deleted',
    changedSinceStaged: item.changedSinceStaged,
    contentId: item.scope === 'unstaged' || item.scope === 'staged' ? item.diffIdentity : null,
    baseRef: summary?.baseRef ?? null,
    baseOid: summary?.baseOid ?? null,
    headOid: summary?.headOid ?? null,
    mergeBase: summary?.mergeBase ?? null,
    commitOid: commit?.commitOid ?? null,
    parentOid: commit?.parentOid ?? null,
    ignoreTrimWhitespace: context.ignoreTrimWhitespace
  }
}

export async function loadMobileDiffReviewDiff(
  client: RpcClient,
  worktreeId: string,
  input: MobileReviewDiffInput,
  /** The user opened or retried this file, so the read may start a stopped WSL distro. */
  wakeWslDistro = false
): Promise<ReviewDiffState> {
  const wake = wakeWslDistro ? { wakeWslDistro: true } : {}
  const pending =
    input.scope === 'commit'
      ? await requestCommitFileDiff(client, worktreeId, input, wake)
      : input.scope === 'branch'
        ? await requestBranchFileDiff(client, worktreeId, input, wake)
        : await requestWorktreeFileDiff(client, worktreeId, input, wake)
  if (!pending.reply.ok) {
    // Read the raw code because diff_too_large selects a render mode rather than a failure.
    if (pending.reply.error?.code === 'diff_too_large') {
      return { kind: 'too-large', itemKey: input.itemKey }
    }
    // A fixed comparison returns its deleted side, so a refusal there is a failed read.
    if (input.deleted && input.scope !== 'commit' && input.scope !== 'branch') {
      return { kind: 'deleted', itemKey: input.itemKey }
    }
  }
  let result: MobileReviewGitDiffResult
  try {
    result = pending.interpret(pending.reply)
  } catch (error) {
    throw new Error(
      refusedRpcMessageOrFallback(
        error,
        translate('session.diffReviewLoaders.diffLoadFailed', 'Unable to load diff')
      )
    )
  }
  if (result.kind === 'binary') {
    // Branch and commit diffs don't flag deletion; their fixed status proves it. Worktree diffs flag it.
    const provenDeleted = input.deleted && (input.scope === 'branch' || input.scope === 'commit')
    const dataUri = mobileDiffImageDataUri(
      provenDeleted ? { ...result, modifiedDeleted: true } : result
    )
    if (dataUri) {
      return { kind: 'image', itemKey: input.itemKey, dataUri }
    }
    if (
      !input.deleted &&
      !input.changedSinceStaged &&
      result.modifiedDeleted !== true &&
      (input.scope === 'unstaged' || input.scope === 'staged')
    ) {
      const media = playableMobileFileMedia(worktreeId, input.filePath)
      if (media) {
        media.relativePath = await mobileTaskFilePath(client, worktreeId, input.filePath)
        return { kind: 'media', itemKey: input.itemKey, media }
      }
    }
    return { kind: 'binary', itemKey: input.itemKey }
  }
  if (result.kind === 'too-large') {
    return { kind: 'too-large', itemKey: input.itemKey, byteLength: result.byteLength }
  }
  const diff = buildMobileDiffLines(result.originalContent, result.modifiedContent, {
    ignoreTrimWhitespace: input.ignoreTrimWhitespace
  })
  const language = resolveMobileSyntaxLanguage(input.filePath)
  return {
    kind: 'ready',
    itemKey: input.itemKey,
    lines: highlightMobileDiffLines(diff.lines, language),
    truncated: diff.truncated,
    // Raw fetched text, so whitespace settings and the preview cap never change a note's content id.
    unstagedDiffContent:
      input.scope === 'unstaged' ? [result.originalContent, result.modifiedContent] : undefined
  }
}

async function requestWorktreeFileDiff(
  client: RpcClient,
  worktreeId: string,
  input: MobileReviewDiffInput,
  wake: { wakeWslDistro?: boolean }
): Promise<PendingFileDiff> {
  const staged = input.scope === 'staged'
  const reply = await reviewFileDiffRead.request(client, {
    worktree: `id:${worktreeId}`,
    filePath: input.filePath,
    staged,
    ...(staged && input.oldPath ? { oldPath: input.oldPath } : {}),
    ...wake
  })
  return { reply, interpret: (settled) => reviewFileDiffRead.interpret(settled) }
}

async function requestBranchFileDiff(
  client: RpcClient,
  worktreeId: string,
  input: MobileReviewDiffInput,
  wake: { wakeWslDistro?: boolean }
): Promise<PendingFileDiff> {
  const { baseRef, baseOid, headOid, mergeBase } = input
  if (!baseRef || !headOid || !mergeBase) {
    throw new Error(
      translate(
        'session.diffReviewLoaders.committedDiffUnavailable',
        'Committed diff is unavailable'
      )
    )
  }
  const reply = await reviewBranchFileDiffRead.request(client, {
    worktree: `id:${worktreeId}`,
    filePath: input.filePath,
    ...(input.oldPath ? { oldPath: input.oldPath } : {}),
    compare: { baseRef, ...(baseOid ? { baseOid } : {}), headOid, mergeBase },
    ...wake
  })
  return { reply, interpret: (settled) => reviewBranchFileDiffRead.interpret(settled) }
}

async function requestCommitFileDiff(
  client: RpcClient,
  worktreeId: string,
  input: MobileReviewDiffInput,
  wake: { wakeWslDistro?: boolean }
): Promise<PendingFileDiff> {
  if (!input.commitOid) {
    throw new Error(
      translate('session.diffReviewLoaders.commitDiffUnavailable', 'Commit diff is unavailable')
    )
  }
  const reply = await reviewCommitFileDiffRead.request(client, {
    worktree: `id:${worktreeId}`,
    filePath: input.filePath,
    commitOid: input.commitOid,
    ...(input.parentOid ? { parentOid: input.parentOid } : {}),
    ...(input.oldPath ? { oldPath: input.oldPath } : {}),
    ...wake
  })
  return { reply, interpret: (settled) => reviewCommitFileDiffRead.interpret(settled) }
}
