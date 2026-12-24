import { errorMessage } from '#shared/errors/error-message'
import { toast } from 'sonner'
import type { useTranslate } from '@/i18n/use-translate'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { WorkerDockMoveTarget } from '../../../native-chat/tools/tasks/dock/worker-dock-move'
import { chatMoveTargetName } from '../../../native-chat/pane/move/chat-move-actions'

const LOCAL = { kind: 'local' } as const
// The target rebuilds the workspace and every chat follows before the move answers.
const WORKSPACE_MOVE_TIMEOUT_MS = 30 * 60 * 1000

type Translate = ReturnType<typeof useTranslate>

type WorkspaceMoveReceipt = {
  path: string | null
  branch: string | null
  chats: { moved: number; failed: string[] }
  sourceRemoved: boolean
  warnings: string[]
}

/** Runs `orchestration.workspaceMove` with a progress toast that turns into the result. */
export async function runWorkspaceMove(args: {
  worktreeId: string
  from: string | null
  target: WorkerDockMoveTarget
  /** Cut chats that are in a turn; each agent resumes from where it stopped. */
  force: boolean
  t: Translate
}): Promise<boolean> {
  const { worktreeId, from, target, force, t } = args
  const name = chatMoveTargetName(target, t)
  const pending = toast.loading(
    t('components.sidebar.hostMove.workspaceMoving', 'Moving the workspace to {{name}}…', { name })
  )
  try {
    const receipt = await callRuntimeRpc<WorkspaceMoveReceipt>(
      LOCAL,
      'orchestration.workspaceMove',
      {
        worktree: worktreeId,
        ...(from ? { from } : {}),
        to: target.id,
        ...(force ? { force } : {})
      },
      { timeoutMs: WORKSPACE_MOVE_TIMEOUT_MS }
    )
    const notes = [
      receipt.branch
        ? t(
            'components.sidebar.hostMove.workspaceMovedBranch',
            'It is on branch {{branch}} there.',
            {
              branch: receipt.branch
            }
          )
        : null,
      receipt.chats.moved > 0
        ? t('components.sidebar.hostMove.workspaceMovedChats', '{{count}} chats resumed there.', {
            count: receipt.chats.moved
          })
        : null,
      ...receipt.warnings
    ].filter((note): note is string => note !== null)
    const done = receipt.warnings.length > 0 ? toast.warning : toast.success
    done(t('components.sidebar.hostMove.workspaceMoved', 'Workspace moved to {{name}}', { name }), {
      id: pending,
      ...(notes.length > 0 ? { description: notes.join(' ') } : {})
    })
    return true
  } catch (error) {
    toast.error(
      t('components.sidebar.hostMove.workspaceFailed', 'The workspace was not moved: {{reason}}', {
        reason: errorMessage(error)
      }),
      { id: pending }
    )
    return false
  }
}
