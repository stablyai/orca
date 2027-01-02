import type { NativeChatSession } from '#shared/native-chat/native-chat-types'
import type { StructuredAgentSessionLaunchLifecycle } from '@/lib/agent-session/launch/structured-agent-session-launch-registry'

/** Ready renders the transcript; isWorking adds live activity. Other variants replace the pane. */
export type NativeChatViewState =
  | { kind: 'loading' }
  | { kind: 'error'; message?: string }
  | { kind: 'empty' }
  | { kind: 'ready'; isWorking: false }
  | { kind: 'ready'; isWorking: true }

/** Keep messages through loading and retryable errors; non-retrying errors replace the pane so local echoes cannot hide failure. */
export function selectNativeChatViewState(
  session: NativeChatSession,
  { readRetries = false }: { readRetries?: boolean } = {}
): NativeChatViewState {
  // No text of its own: the empty state supplies the pane's translated line.
  const error: NativeChatViewState | null =
    session.status === 'error'
      ? { kind: 'error', ...(session.error ? { message: session.error } : {}) }
      : null
  if (error && !readRetries) {
    return error
  }
  if (session.messages.length > 0) {
    return { kind: 'ready', isWorking: session.status === 'working' }
  }
  if (error) {
    return error
  }
  if (session.status === 'loading') {
    return { kind: 'loading' }
  }
  // Unflushed known sessions stay visually loading, retaining working status for Stop (#11032).
  if (session.status === 'working' && session.sessionId !== null) {
    return { kind: 'loading' }
  }
  // Before session discovery, transient working hooks must not replace the empty state with a spinner.
  return { kind: 'empty' }
}

/** Before the first read, resumes and launches restored after a restart remain reading while launch/read can deliver history; failed/unconfirmed ones are unread, new/cancelled chats known. */
export function structuredChatHistoryPhase(
  launch: {
    launch?: { kind: 'new' | 'resume'; restored?: true }
    lifecycle: StructuredAgentSessionLaunchLifecycle | null
    transportEnabled: boolean
  },
  read: {
    status: 'idle' | 'loading' | 'ready' | 'error'
    /** False when its host has nothing of the chat to read: what is drawn here is all of it. */
    readable: boolean
  }
): 'reading' | 'unread' | 'known' {
  const readStatus = read.status
  const startedHere = launch.launch?.kind === 'new' && !launch.launch.restored
  if (startedHere || !read.readable) {
    return 'known'
  }
  if (launch.transportEnabled) {
    return readStatus === 'ready' ? 'known' : 'reading'
  }
  if (launch.lifecycle === 'pending') {
    return 'reading'
  }
  return launch.lifecycle === 'failed' || launch.lifecycle === 'visibility-unknown'
    ? 'unread'
    : 'known'
}

/** True on an already-created empty chat before any turn or history exists. */
export function isPreWorkEmptyStructuredChat(
  historyPhase: 'reading' | 'unread' | 'known',
  viewState: NativeChatViewState,
  controller: { hasOlder: boolean; turnId: string | null }
): boolean {
  return (
    historyPhase === 'known' &&
    viewState.kind === 'empty' &&
    !controller.hasOlder &&
    controller.turnId === null
  )
}
