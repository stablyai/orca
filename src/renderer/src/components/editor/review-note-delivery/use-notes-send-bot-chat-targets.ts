import { useMemo } from 'react'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { useShallow } from '@/store/shallow'
import { useBots } from '@/lib/bot-catalog'
import { selectBotsEnabled } from '@/lib/bots-enabled'
import { canTakeTask } from '@/lib/bot-host-views'
import { useBotChatTreeReads } from '@/components/bots/chat-tree/use-bot-chat-tree'
import { selectKnownWorktreeById } from '@/store/workspaces/selection/known-worktree-selection'
import type { Bot } from '#shared/bot-types'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { useNotesSendTargets } from './use-notes-send-targets'
import {
  deriveNotesSendBotChatTargets,
  type NotesSendBotChatTarget
} from './notes-send-bot-chat-targets'

const NO_BOTS: readonly Bot[] = []
const WORKTREE_FIELDS = [
  'activeWorktreeId',
  'activeWorkspaceExecutionHostId',
  'detectedWorktreesByRepo',
  'floatingWorkspacePath',
  'folderWorkspaces',
  'projectGroups',
  'repos',
  'worktreesByRepo'
] as const

/** The open bot chats this workspace's workers were dispatched from, for the notes menu's Bot chats
 *  group; none until each bot's chats are read, or for a bot that can't take a message now. */
export function useNotesSendBotChatTargets(
  worktreeId: string,
  enabled: boolean
): NotesSendBotChatTarget[] {
  const botsEnabled = useAppStoreFields(['settings', 'orcaProfileAuthStatus'], selectBotsEnabled)
  const bots = useBots(enabled && botsEnabled)
  const reads = useBotChatTreeReads(enabled && botsEnabled ? bots : NO_BOTS)
  const worktreeHostId = useAppStoreFields(
    WORKTREE_FIELDS,
    useShallow(
      (state) => selectKnownWorktreeById(state, worktreeId)?.hostId ?? LOCAL_EXECUTION_HOST_ID
    )
  )
  const sendTargets = useNotesSendTargets(worktreeId)
  const listedSessionIds = useMemo(() => {
    const sessionIds = new Set<string>()
    for (const { target } of sendTargets) {
      if (target.messageTarget.kind === 'structured-session') {
        sessionIds.add(target.messageTarget.sessionId)
      }
    }
    return sessionIds
  }, [sendTargets])
  const placeable = useMemo(
    () =>
      bots.flatMap((bot, index) => (canTakeTask(bot) ? [{ bot, read: reads[index] ?? null }] : [])),
    [bots, reads]
  )
  return useMemo(
    () => deriveNotesSendBotChatTargets(placeable, worktreeId, worktreeHostId, listedSessionIds),
    [placeable, worktreeId, worktreeHostId, listedSessionIds]
  )
}
