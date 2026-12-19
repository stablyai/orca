import type { editor as monacoEditor } from 'monaco-editor'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { parseWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { selectMarkdownDocumentWorktreePath } from '../editor/markdown/documents/markdown-document-worktree-path-selector'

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

function buildDiffHunk(lines: string[], startLine: number, endLine: number) {
  const firstLine = Math.max(1, startLine - HUNK_CONTEXT_LINES)
  const lastLine = Math.min(lines.length, endLine + HUNK_CONTEXT_LINES)
  return {
    firstLine,
    lines: lines.slice(firstLine - 1, Math.min(lastLine, firstLine - 1 + HUNK_MAX_LINES))
  }
}

async function sendDiffCommentToAgent(args: {
  to: string
  ticketId: string
  filePath: string
  startLine: number
  endLine: number
  fileLines: string[]
  instruction: string
}): Promise<boolean> {
  const { fileLines, ...message } = args
  let failure: string | null = null
  try {
    const result = await window.api.plugins.invokeCommand({
      ...PLUGIN_COMMAND,
      args: {
        op: 'send',
        ...message,
        hunk: buildDiffHunk(fileLines, message.startLine, message.endLine)
      }
    })
    if (typeof result === 'object' && result !== null && 'error' in result) {
      failure = typeof result.error === 'string' ? result.error : null
    }
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error)
  }
  if (failure) {
    toast.error(
      translate('auto.components.diff.comments.factorySendFailed', 'Could not send to the agent'),
      { description: failure }
    )
    return false
  }
  toast.success(
    translate('auto.components.diff.comments.factorySent', 'Sent to {{value0}}', {
      value0: message.to
    })
  )
  return true
}

export function factoryTargetLoader(worktreeId?: string, filePath?: string) {
  return worktreeId && filePath ? () => loadFactoryTargets(worktreeId) : undefined
}

/** A factory send replaces the local note; false restores the draft like a failed save. */
export function factoryCreateComment(
  editor: monacoEditor.ICodeEditor,
  filePath: string | undefined,
  target: { name: string; ticketId: string } | undefined
) {
  if (!target || !filePath) {
    return undefined
  }
  return (args: { lineNumber: number; startLine?: number; body: string }): Promise<boolean> =>
    sendDiffCommentToAgent({
      to: target.name,
      ticketId: target.ticketId,
      filePath,
      startLine: args.startLine ?? args.lineNumber,
      endLine: args.lineNumber,
      fileLines: editor.getModel()?.getLinesContent() ?? [],
      instruction: args.body
    })
}
