import type { editor as monacoEditor } from 'monaco-editor'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { parseWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { selectMarkdownDocumentWorktreePath } from '../editor/markdown/documents/markdown-document-worktree-path-selector'
import { useReviewBundleStore } from './review-bundle-store'
import { saveFactorySentNote } from './factory-sent-note'
import type { DiffCommentOwner } from '@/store/slices/diff-comments/diff-comment-owner'

const PLUGIN_COMMAND = { pluginKey: 'quibo.quibo-factory', commandId: 'send-diff-comment' }
const HUNK_CONTEXT_LINES = 2
const HUNK_MAX_LINES = 200

export type FactoryTarget = { name: string; role: 'worker' | 'architect' }
export type FactoryTargets = { ticketId: string; agents: FactoryTarget[] }

function isFactoryTargets(value: unknown): value is FactoryTargets {
  return (
    typeof value === 'object' &&
    value !== null &&
    'ticketId' in value &&
    typeof value.ticketId === 'string' &&
    'agents' in value &&
    Array.isArray(value.agents) &&
    value.agents.length > 0
  )
}

/** Null whenever the factory has no one to offer, which leaves the note flow untouched. */
async function loadFactoryTargets(worktreeId: string): Promise<FactoryTargets | null> {
  const state = useAppStore.getState()
  const path = selectMarkdownDocumentWorktreePath(state, worktreeId)
  if (!path) {
    return null
  }
  const scope = parseWorkspaceKey(worktreeId)
  const worktree = state.getKnownWorktreeById(worktreeId)
  const name =
    scope?.type === 'folder'
      ? selectFolderWorkspaces(state).find((folder) => folder.id === scope.folderWorkspaceId)?.name
      : worktree?.displayName
  try {
    const result = await window.api.plugins.invokeCommand({
      ...PLUGIN_COMMAND,
      args: { op: 'targets', workspace: { name, branch: worktree?.branch, path } }
    })
    return isFactoryTargets(result) ? result : null
  } catch {
    // Plugin absent or disabled, or a host without plugin commands.
    return null
  }
}

export function buildDiffHunk(lines: string[], startLine: number, endLine: number) {
  const firstLine = Math.max(1, startLine - HUNK_CONTEXT_LINES)
  const lastLine = Math.min(lines.length, endLine + HUNK_CONTEXT_LINES)
  return {
    firstLine,
    lines: lines.slice(firstLine - 1, Math.min(lastLine, firstLine - 1 + HUNK_MAX_LINES))
  }
}

/** The sent message id ('' if the host gave none), or null when nothing was sent. */
async function dispatchToAgent(to: string, args: Record<string, unknown>): Promise<string | null> {
  let failure: string | null = null
  let messageId = ''
  let held = false
  try {
    const result = await window.api.plugins.invokeCommand({
      ...PLUGIN_COMMAND,
      args: { ...args, to }
    })
    if (typeof result === 'object' && result !== null && 'error' in result) {
      failure = typeof result.error === 'string' ? result.error : null
    }
    held = typeof result === 'object' && result !== null && 'held' in result
    if (typeof result === 'object' && result !== null && 'messageId' in result) {
      messageId = typeof result.messageId === 'string' ? result.messageId : ''
    }
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error)
  }
  if (failure) {
    toast.error(
      translate('auto.components.diff.comments.factorySendFailed', 'Could not send to the agent'),
      { description: failure }
    )
    return null
  }
  // Saved by the worker but not delivered yet; the Inbox shows it until it is.
  if (held) {
    toast.message(
      translate(
        'auto.components.diff.comments.factoryHeld',
        'Not delivered to {{value0}} yet. Check the Factory Inbox.',
        { value0: to }
      )
    )
    return messageId
  }
  toast.success(
    translate('auto.components.diff.comments.factorySent', 'Sent to {{value0}}', { value0: to })
  )
  return messageId
}

/** Sends every queued comment as one message; the queue survives a failed send. */
export async function sendReviewBundle(worktreeId: string): Promise<void> {
  const { bundles, sending, setSending, remove } = useReviewBundleStore.getState()
  const bundle = bundles[worktreeId]
  if (!bundle || sending[worktreeId]) {
    return
  }
  setSending(worktreeId, true)
  const messageId = await dispatchToAgent(bundle.to, {
    op: 'send-bundle',
    ticketId: bundle.ticketId,
    comments: bundle.comments
  })
  if (messageId !== null) {
    for (const comment of bundle.comments) {
      await saveFactorySentNote(worktreeId, comment.owner, comment, { messageId, to: bundle.to })
    }
    remove(
      worktreeId,
      bundle.comments.map((comment) => comment.id)
    )
  }
  setSending(worktreeId, false)
}

export function factoryTargetLoader(worktreeId?: string, filePath?: string) {
  return worktreeId && filePath ? () => loadFactoryTargets(worktreeId) : undefined
}

export type FactoryDraftTarget = { name: string; ticketId: string; queue?: boolean }

/** A factory send replaces the local note; false restores the draft like a failed save. */
export function factoryCreateComment(
  editor: monacoEditor.ICodeEditor,
  worktreeId: string | undefined,
  filePath: string | undefined,
  target: FactoryDraftTarget | undefined,
  owner?: DiffCommentOwner | null
) {
  if (!target || !worktreeId || !filePath) {
    return undefined
  }
  return (args: { lineNumber: number; startLine?: number; body: string }): Promise<boolean> => {
    const startLine = args.startLine ?? args.lineNumber
    const comment = {
      filePath,
      startLine,
      endLine: args.lineNumber,
      // Captured now so a later edit cannot shift what the reviewer pointed at.
      hunk: buildDiffHunk(editor.getModel()?.getLinesContent() ?? [], startLine, args.lineNumber),
      instruction: args.body
    }
    if (target.queue) {
      useReviewBundleStore
        .getState()
        .add(worktreeId, target, { ...comment, owner: owner ?? undefined })
      return Promise.resolve(true)
    }
    return dispatchToAgent(target.name, {
      op: 'send',
      ticketId: target.ticketId,
      ...comment
    }).then(async (messageId) => {
      if (messageId === null) {
        return false
      }
      await saveFactorySentNote(worktreeId, owner, comment, { messageId, to: target.name })
      return true
    })
  }
}
