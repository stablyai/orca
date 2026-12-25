import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { getStructuredAgentSessionStatusFeed } from '@/runtime/native-chat/status/structured-agent-session-status-feed'

/** Past this, today's default surface opens rather than a workspace left waiting on the chat host. */
const FIRST_ANSWER_WAIT_MS = 2_000

/** Whether this machine lists a closed chat in the workspace, once its chat host first answers. */
export async function listsClosedChats(worktreeId: string): Promise<boolean> {
  // A paired web client has no chat host of its own to ask.
  if (isPairedWebClientWindow()) {
    return false
  }
  const feed = getStructuredAgentSessionStatusFeed({ kind: 'local' })
  const release = feed.followPassively()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      feed.whenAnswered(),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, FIRST_ANSWER_WAIT_MS)
      })
    ])
    return feed.getClosedChats(worktreeId).length > 0
  } finally {
    clearTimeout(timer)
    release()
  }
}
