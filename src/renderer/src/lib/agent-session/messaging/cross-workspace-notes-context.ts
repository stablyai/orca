import {
  AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT,
  type AgentSessionAttachmentPathUploadResult
} from '../../../../../shared/agent-session/agent-session-attachments'
import type { BotItemStatus } from '../../../../../shared/bots/items/bot-items'
import type {
  DiffComment,
  DiffReviewScope
} from '../../../../../shared/file-review/diff-comment-types'

export type CrossWorkspaceNotesDiffMetadata = {
  scopes?: readonly DiffReviewScope[]
  renamedFiles?: readonly { oldPath: string; filePath: string }[]
}

export type CrossWorkspaceNotesItemMetadata = {
  number: number
  title: string
  status: BotItemStatus
}

export type CrossWorkspaceNotesSource = {
  worktreeId: string
  workspaceName: string
  workspacePath?: string | null
  repoName?: string | null
  branch?: string | null
  baseRef?: string | null
  isFolderWorkspace?: boolean
  hostLabel?: string | null
  /** True when the source workspace and destination live on different hosts. */
  crossHost?: boolean
  /** Agents currently open in the source workspace, for parent-bot coordination. */
  sourceAgents?: readonly string[]
  /** Linked Bot item when this child workspace belongs to one. */
  botItem?: CrossWorkspaceNotesItemMetadata | null
  /** Diff review scope and renames collected from the notes being sent. */
  diff?: CrossWorkspaceNotesDiffMetadata | null
  /** True when screenshots live on another non-local host and could not be attached directly. */
  unattachedRemoteImages?: boolean
}

const SCOPE_ORDER: readonly DiffReviewScope[] = ['unstaged', 'staged', 'branch']

function sanitizeInlineValue(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim()
}

function sanitizePathValue(value: string): string {
  return value.replace(/[\r\n]+/g, '').trim()
}

function normalizeBranchName(branch: string | null | undefined): string | null {
  if (!branch) {
    return null
  }
  const trimmed = sanitizeInlineValue(branch).replace(/^refs\/heads\//, '')
  return trimmed && trimmed !== 'HEAD' ? trimmed : null
}

/** Extracts deterministic diff scopes and rename pairs from a batch of review notes. */
export function extractDiffNotesContext(
  notes: readonly Partial<Pick<DiffComment, 'scope' | 'oldPath' | 'filePath'>>[]
): CrossWorkspaceNotesDiffMetadata | null {
  const scopeSet = new Set<DiffReviewScope>()
  const renameSeen = new Set<string>()
  const renamedFiles: { oldPath: string; filePath: string }[] = []

  for (const note of notes) {
    if (note.scope && SCOPE_ORDER.includes(note.scope)) {
      scopeSet.add(note.scope)
    }
    if (note.oldPath && note.filePath && note.oldPath !== note.filePath) {
      const key = `${note.oldPath}\u0000${note.filePath}`
      if (!renameSeen.has(key)) {
        renameSeen.add(key)
        renamedFiles.push({ oldPath: note.oldPath, filePath: note.filePath })
      }
    }
  }

  const scopes = SCOPE_ORDER.filter((scope) => scopeSet.has(scope))
  if (scopes.length === 0 && renamedFiles.length === 0) {
    return null
  }
  return {
    ...(scopes.length > 0 ? { scopes } : {}),
    ...(renamedFiles.length > 0 ? { renamedFiles } : {})
  }
}

/** Prepends source workspace, linked item, and diff context when sending notes outside the current workspace. */
export function formatCrossWorkspaceNotesPrompt(
  prompt: string,
  source: CrossWorkspaceNotesSource
): string {
  const trimmedPrompt = prompt.trim()
  if (!trimmedPrompt) {
    return ''
  }

  const lines: string[] = ['[Source workspace context]']
  const workspaceName = sanitizeInlineValue(source.workspaceName) || source.worktreeId
  lines.push(`Workspace: ${workspaceName} (id: ${sanitizeInlineValue(source.worktreeId)})`)

  const repoName = source.repoName ? sanitizeInlineValue(source.repoName) : ''
  if (repoName && !source.isFolderWorkspace) {
    lines.push(`Repository: ${repoName}`)
  }

  const branch = source.isFolderWorkspace ? null : normalizeBranchName(source.branch)
  if (branch) {
    lines.push(`Branch: ${branch}`)
  }

  const baseRef = source.isFolderWorkspace
    ? null
    : source.baseRef
      ? sanitizeInlineValue(source.baseRef)
      : null
  if (baseRef) {
    lines.push(`Base ref: ${baseRef}`)
  }

  const workspacePath = source.workspacePath ? sanitizePathValue(source.workspacePath) : ''
  if (workspacePath) {
    lines.push(`Path: ${workspacePath}`)
  }

  const hostLabel = source.hostLabel ? sanitizeInlineValue(source.hostLabel) : ''
  if (source.crossHost && hostLabel) {
    lines.push(`Host: ${hostLabel}`)
  }

  if (source.botItem) {
    const title = sanitizeInlineValue(source.botItem.title)
    lines.push(`Bot item: #${source.botItem.number} "${title}" (${source.botItem.status})`)
  }

  const agents = (source.sourceAgents ?? []).map(sanitizeInlineValue).filter(Boolean)
  if (agents.length > 0) {
    lines.push(`Active agents in workspace: ${agents.join(', ')}`)
  }

  const diffScopes = source.diff?.scopes ?? []
  if (diffScopes.length > 0) {
    lines.push(`Diff scope: ${diffScopes.join(', ')}`)
  }

  const renamedFiles = source.diff?.renamedFiles ?? []
  if (renamedFiles.length > 0) {
    const pairs = renamedFiles
      .map((pair) => `${sanitizePathValue(pair.oldPath)} -> ${sanitizePathValue(pair.filePath)}`)
      .join(', ')
    lines.push(`Renamed files: ${pairs}`)
  }

  if (workspacePath && source.diff) {
    lines.push(`Relative file paths below are relative to: ${workspacePath}`)
  }

  if (source.unattachedRemoteImages) {
    lines.push(
      'Screenshots from this remote workspace could not be attached directly; refer to the image paths below on that host.'
    )
  }

  return `${lines.join('\n')}\n\n${trimmedPrompt}`
}

/** Appends a text-only fallback note when a paired host lacks chat image upload capability. */
export function formatUnsupportedHostImageUploadPrompt(prompt: string): string {
  return `${prompt}\n\nNote: Screenshots could not be attached because this paired host does not support chat image uploads; the local image paths above are not accessible from this host.`
}

/** Appends a note listing same-host screenshots omitted due to the per-message image limit. */
export function formatSameHostOverflowNotePrompt(
  prompt: string,
  overflowPaths: readonly string[]
): string {
  if (overflowPaths.length === 0) {
    return prompt
  }
  const lines = [
    `Note: Some screenshots were not attached because of the ${AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT}-image per-message limit:`,
    ...overflowPaths.map((path) => `- ${sanitizePathValue(path)}`)
  ]
  return prompt ? `${prompt}\n\n${lines.join('\n')}` : lines.join('\n')
}

/** Rewrites uploaded screenshot paths and annotates any unattached images; falls back to text-only if none upload. */
export function resolveCrossHostNoteImageUpload(
  prompt: string,
  uploadResult: AgentSessionAttachmentPathUploadResult,
  overflowPaths: readonly string[] = []
): { prompt: string; attachmentPaths: string[] } {
  const unattached = [
    ...uploadResult.failed.map((entry) => ({
      sourcePath: sanitizePathValue(entry.sourcePath),
      reason: sanitizeInlineValue(entry.reason) || 'upload failed'
    })),
    ...uploadResult.skipped.map((entry) => ({
      sourcePath: sanitizePathValue(entry.sourcePath),
      reason: `skipped: ${sanitizeInlineValue(entry.reason)}`
    })),
    ...overflowPaths.map((sourcePath) => ({
      sourcePath: sanitizePathValue(sourcePath),
      reason: `exceeds ${AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT}-image per-message limit`
    }))
  ]

  let rewrittenPrompt = prompt
  for (const entry of uploadResult.uploaded) {
    rewrittenPrompt = rewrittenPrompt.replaceAll(entry.sourcePath, entry.path)
  }

  if (unattached.length > 0) {
    const lead =
      uploadResult.uploaded.length === 0
        ? 'Note: Screenshots could not be attached and their local paths above are not accessible from this host:'
        : 'Note: Some screenshots could not be attached and their local paths above are not accessible from this host:'
    const noteLines = [
      lead,
      ...unattached.map((entry) => `- ${entry.sourcePath} (${entry.reason})`)
    ]
    rewrittenPrompt = `${rewrittenPrompt}\n\n${noteLines.join('\n')}`
  }

  return {
    prompt: rewrittenPrompt,
    attachmentPaths: uploadResult.uploaded.map((entry) => entry.path)
  }
}
