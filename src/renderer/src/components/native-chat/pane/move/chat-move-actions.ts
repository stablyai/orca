import { errorMessage } from '#shared/errors/error-message'
import { toast } from 'sonner'
import type { useTranslate } from '@/i18n/use-translate'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import {
  readWorkerDockMoveTargets,
  type WorkerDockMoveTarget
} from '../../tools/tasks/dock/worker-dock-move'

const HERE = 'here'
const LOCAL = { kind: 'local' } as const

/** The chat a move carries: a native chat, or a terminal pane running Claude or Codex. */
export type ChatMoveSource =
  | { kind: 'chat'; sessionId: string }
  | { kind: 'terminal'; paneKey: string; worktreeId: string }

export type ChatMoveResult = { name: string; branch: string | null }

type Translate = ReturnType<typeof useTranslate>

/** Every computer the chat can go to, minus the one it runs on (`from`, null for this computer). */
export async function loadChatMoveTargets(from: string | null): Promise<WorkerDockMoveTarget[]> {
  try {
    // This Orca coordinates every move: it is paired with the chat's host and the target.
    const all = readWorkerDockMoveTargets(
      await callRuntimeRpc(LOCAL, 'orchestration.workerMoveTargets', {})
    )
    return all.filter((target) => target.id !== (from ?? HERE))
  } catch {
    return []
  }
}

/** Why a target cannot take a chat; null when it can. Same rule the move itself enforces. */
export function chatMoveTargetRefusal(target: WorkerDockMoveTarget, t: Translate): string | null {
  return target.trust === 'none'
    ? t(
        'components.native-chat.move.untrusted',
        'Trust is none: raise it to restricted in Fleet first'
      )
    : null
}

export function chatMoveTargetName(target: WorkerDockMoveTarget, t: Translate): string {
  return target.name ?? t('components.native-chat.move.thisComputer', 'this computer')
}

/** Runs `orchestration.chatMove` with a progress toast that turns into the result. */
export async function runChatMove(args: {
  source: ChatMoveSource
  from: string | null
  target: WorkerDockMoveTarget
  /** Cut a turn in progress; the agent resumes from where it stopped. */
  force?: boolean
  t: Translate
}): Promise<ChatMoveResult | null> {
  const { source, from, target, force, t } = args
  const name = chatMoveTargetName(target, t)
  const pending = toast.loading(
    t('components.native-chat.move.moving', 'Moving the chat to {{name}}…', { name })
  )
  try {
    const receipt = await callRuntimeRpc(LOCAL, 'orchestration.chatMove', {
      source,
      ...(from ? { from } : {}),
      to: target.id,
      ...(force ? { force: true } : {})
    })
    const branch = readBranch(receipt)
    toast.success(t('components.native-chat.move.moved', 'Chat moved to {{name}}', { name }), {
      id: pending,
      ...(branch
        ? {
            description: t(
              'components.native-chat.move.movedBranch',
              'It runs there now, on branch {{branch}}.',
              { branch }
            )
          }
        : {})
    })
    return { name, branch }
  } catch (error) {
    toast.error(
      t('components.native-chat.move.failed', 'The chat was not moved: {{reason}}', {
        reason: errorMessage(error)
      }),
      { id: pending }
    )
    return null
  }
}

function readBranch(receipt: unknown): string | null {
  return receipt &&
    typeof receipt === 'object' &&
    'branch' in receipt &&
    typeof receipt.branch === 'string'
    ? receipt.branch
    : null
}
