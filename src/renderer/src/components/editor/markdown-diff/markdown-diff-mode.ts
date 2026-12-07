import { RICH_MARKDOWN_MAX_SIZE_BYTES } from '../../../../../shared/editor/markdown/rich-markdown-size-limit'
import { isClipboardTextByteLengthOverLimit } from '../../../../../shared/clipboard/clipboard-text'
import {
  isPosixAbsolutePath,
  isWindowsAbsolutePathLike
} from '../../../../../shared/file-access/cross-platform-path'

/** Cap each rendered diff side at the benchmarked rich-Markdown budget to avoid main-thread stalls. */
export const MARKDOWN_DIFF_MAX_BYTES = RICH_MARKDOWN_MAX_SIZE_BYTES

export type MarkdownDiffViewPreference = 'rendered' | 'source'

export type MarkdownDiffIneligibleReason =
  | 'not-markdown'
  | 'binary'
  | 'large-diff-limit'
  | 'oversized'
  | 'unresolved-conflict'

export type MarkdownDiffEligibility =
  | { eligible: true }
  | { eligible: false; reason: MarkdownDiffIneligibleReason }

export type EffectiveMarkdownDiffViewMode = 'rendered' | 'source' | 'oversized-notice'

const CONFLICT_START_LINE = /^<{7}(?: |$)/m
const CONFLICT_MID_LINE = /^={7}$/m
const CONFLICT_END_LINE = /^>{7}(?: |$)/m

export function hasUnresolvedConflictMarkers(content: string): boolean {
  return (
    CONFLICT_START_LINE.test(content) &&
    CONFLICT_MID_LINE.test(content) &&
    CONFLICT_END_LINE.test(content)
  )
}

export function exceedsMarkdownDiffSizeLimit(
  originalContent: string,
  modifiedContent: string
): boolean {
  return (
    isClipboardTextByteLengthOverLimit(originalContent, MARKDOWN_DIFF_MAX_BYTES) ||
    isClipboardTextByteLengthOverLimit(modifiedContent, MARKDOWN_DIFF_MAX_BYTES)
  )
}

export function resolveMarkdownDiffEligibility({
  isMarkdown,
  isBinary = false,
  isLargeDiffLimited = false,
  hasUnresolvedConflict = false,
  originalContent,
  modifiedContent
}: {
  isMarkdown: boolean
  isBinary?: boolean
  isLargeDiffLimited?: boolean
  hasUnresolvedConflict?: boolean
  originalContent: string
  modifiedContent: string
}): MarkdownDiffEligibility {
  if (!isMarkdown) {
    return { eligible: false, reason: 'not-markdown' }
  }
  if (isBinary) {
    return { eligible: false, reason: 'binary' }
  }
  if (isLargeDiffLimited) {
    return { eligible: false, reason: 'large-diff-limit' }
  }
  if (
    hasUnresolvedConflict ||
    hasUnresolvedConflictMarkers(originalContent) ||
    hasUnresolvedConflictMarkers(modifiedContent)
  ) {
    return { eligible: false, reason: 'unresolved-conflict' }
  }
  if (exceedsMarkdownDiffSizeLimit(originalContent, modifiedContent)) {
    return { eligible: false, reason: 'oversized' }
  }
  return { eligible: true }
}

export function resolveEffectiveMarkdownDiffViewMode({
  requestedMode,
  eligibility
}: {
  requestedMode: MarkdownDiffViewPreference | undefined
  eligibility: MarkdownDiffEligibility
}): EffectiveMarkdownDiffViewMode {
  if (!eligibility.eligible) {
    if (eligibility.reason === 'oversized' && requestedMode === 'rendered') {
      return 'oversized-notice'
    }
    return 'source'
  }
  return requestedMode ?? 'rendered'
}

export function hasValidMarkdownDiffResourceBase(basePath: string | undefined): boolean {
  if (!basePath) {
    return false
  }
  const trimmed = basePath.trim()
  return isPosixAbsolutePath(trimmed) || isWindowsAbsolutePathLike(trimmed)
}

export function resolveSingleFileMarkdownDiffViewState({
  diffContent,
  hasUnresolvedConflict,
  draftContent,
  storedMode
}: {
  diffContent:
    | {
        kind: 'binary'
      }
    | {
        kind: 'text'
        originalContent: string
        modifiedContent: string
        largeDiffRenderLimit?: { limited: boolean }
      }
    | undefined
  hasUnresolvedConflict: boolean
  draftContent: string | undefined
  storedMode: 'source' | 'preview' | 'rich' | undefined
}): { mode: 'source' | 'preview'; hideToggle: boolean; automaticSourceFallback: boolean } {
  const eligibility: MarkdownDiffEligibility =
    diffContent !== undefined
      ? resolveMarkdownDiffEligibility({
          isMarkdown: true,
          isBinary: diffContent.kind === 'binary',
          isLargeDiffLimited:
            diffContent.kind === 'text' && diffContent.largeDiffRenderLimit?.limited === true,
          hasUnresolvedConflict,
          originalContent: diffContent.kind === 'text' ? diffContent.originalContent : '',
          modifiedContent:
            diffContent.kind === 'text' ? (draftContent ?? diffContent.modifiedContent) : ''
        })
      : hasUnresolvedConflict
        ? { eligible: false, reason: 'unresolved-conflict' }
        : { eligible: true }
  const baseIneligible =
    draftContent !== undefined &&
    diffContent?.kind === 'text' &&
    !resolveMarkdownDiffEligibility({
      isMarkdown: true,
      isLargeDiffLimited: diffContent.largeDiffRenderLimit?.limited === true,
      hasUnresolvedConflict,
      originalContent: diffContent.originalContent,
      modifiedContent: diffContent.modifiedContent
    }).eligible
  const requestedMode: MarkdownDiffViewPreference | undefined =
    storedMode === 'source' ? 'source' : storedMode === 'preview' ? 'rendered' : undefined
  const automaticSourceFallback =
    requestedMode === undefined &&
    diffContent !== undefined &&
    (!eligibility.eligible || baseIneligible)
  const effective = automaticSourceFallback
    ? 'source'
    : resolveEffectiveMarkdownDiffViewMode({ requestedMode, eligibility })
  return {
    mode: effective === 'source' ? 'source' : 'preview',
    hideToggle: !eligibility.eligible && eligibility.reason !== 'oversized',
    automaticSourceFallback
  }
}

export function resolveSectionMarkdownDiffState({
  language,
  loading,
  error,
  loadOnDemand,
  diffKind,
  isLargeDiffLimited,
  originalContent,
  modifiedContent,
  requestedMode,
  resourceBasePath
}: {
  language: string
  loading: boolean
  error: string | undefined
  loadOnDemand: boolean | undefined
  diffKind: 'text' | 'binary' | undefined
  isLargeDiffLimited: boolean
  originalContent: string
  modifiedContent: string
  requestedMode: MarkdownDiffViewPreference | undefined
  resourceBasePath?: string
}): {
  effectiveMode: EffectiveMarkdownDiffViewMode
  isRendered: boolean
  showToggle: boolean
} {
  const isMarkdownTextDiff =
    language === 'markdown' &&
    !loading &&
    !error &&
    !loadOnDemand &&
    diffKind === 'text' &&
    !isLargeDiffLimited &&
    hasValidMarkdownDiffResourceBase(resourceBasePath)
  if (!isMarkdownTextDiff) {
    return { effectiveMode: 'source', isRendered: false, showToggle: false }
  }
  const eligibility = resolveMarkdownDiffEligibility({
    isMarkdown: true,
    isLargeDiffLimited,
    originalContent,
    modifiedContent
  })
  const effectiveMode = resolveEffectiveMarkdownDiffViewMode({ requestedMode, eligibility })
  return {
    effectiveMode,
    isRendered: effectiveMode === 'rendered' || effectiveMode === 'oversized-notice',
    showToggle: eligibility.eligible || eligibility.reason === 'oversized'
  }
}
