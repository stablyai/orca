import { findBotByWorkspace } from '@/components/bots/bot-workspace'
import type { Bot } from '../../../../../shared/bot-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { ResumeCandidate } from '../tree/native-chat-resume-on-restart-grouping'

/** The bot whose chat a resumed row is, among `bots` of `hostId`, the host the report came from. */
export function resumeRowBot(
  bots: readonly Bot[],
  candidate: Pick<ResumeCandidate, 'workspaceId' | 'surface' | 'executionHostId'>,
  hostId: ExecutionHostId
): Bot | null {
  // A terminal worker can run in a bot's folder without being one of its chats.
  if (candidate.surface === 'terminal') {
    return null
  }
  // A chat on another machine (an SSH workspace in this report) is never this host's bot's, even
  // when its workspace id happens to match a home here.
  if ((candidate.executionHostId ?? LOCAL_EXECUTION_HOST_ID) !== hostId) {
    return null
  }
  return findBotByWorkspace(bots, candidate.workspaceId, hostId)
}
