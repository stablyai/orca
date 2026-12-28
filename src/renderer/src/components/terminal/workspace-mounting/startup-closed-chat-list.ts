import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { getStructuredAgentSessionStatusFeed } from '@/runtime/native-chat/status/structured-agent-session-status-feed'

/** Past this, today's default surface opens rather than a workspace left waiting on the chat host. */
const FIRST_ANSWER_WAIT_MS = 2_000

/** Whether the workspace's host lists a closed chat, once it answers. */
export async function listsClosedChats(
  worktreeId: string,
  executionHostId: ExecutionHostId | null
): Promise<boolean> {
  // A paired web client has no chat host of its own to ask.
  if (isPairedWebClientWindow()) {
    return false
  }
  const target = structuredAgentSessionTargetForHost(executionHostId ?? LOCAL_EXECUTION_HOST_ID)
  if (!target) {
    return false
  }
  const feed = getStructuredAgentSessionStatusFeed(target)
  const release = feed.followPassively()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const answered = await Promise.race([
      feed.whenAnswered().then(() => true),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), FIRST_ANSWER_WAIT_MS)
      })
    ])
    return answered && feed.getClosedChats(worktreeId).length > 0
  } finally {
    clearTimeout(timer)
    release()
  }
}
