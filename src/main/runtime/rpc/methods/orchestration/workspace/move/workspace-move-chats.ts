import type { z } from 'zod'
import type { RpcContext } from '../../../../core'
import type { WorkspaceMoveParams } from '../../../../../../../shared/rpc-contract/orchestration/orchestration-workspace-move-params'
import { moveChat } from '../../chat/move/chat-move'
import type { WorkspaceMoveDescription } from './workspace-move-source'
import type { WorkspaceRestoreReceipt } from './workspace-archive-restore'
import { messageOf, optional } from './workspace-move-calls'

type MoveParams = z.infer<typeof WorkspaceMoveParams>

export type WorkspaceChatsMoved = { moved: number; failed: string[] }

/** Each chat moves on its own, into the rebuilt worktree; one that fails stays where it was. */
export async function moveChatsInto(
  params: MoveParams,
  ctx: RpcContext,
  place: WorkspaceMoveDescription,
  restored: WorkspaceRestoreReceipt
): Promise<WorkspaceChatsMoved> {
  const failed: string[] = []
  let moved = 0
  for (const chat of place.chats) {
    try {
      await moveChat(
        {
          source: chat,
          to: params.to,
          ...optional('from', params.from),
          ...optional('repo', restored.repo),
          ...(params.force ? { force: true } : {}),
          worktreeName: restored.worktreeName
        },
        ctx
      )
      moved += 1
    } catch (error) {
      failed.push(messageOf(error))
    }
  }
  return { moved, failed }
}

export function chatsLeftWarning(count: number): string {
  return `${count === 1 ? 'A chat' : `${count} chats`} did not move and stayed with the workspace here, so it was kept; move ${count === 1 ? 'it' : 'them'} again, or remove the workspace here yourself.`
}
