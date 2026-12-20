// An accepted bot call starts in the window that shows its chat, which need not be the one that
// accepted it: only a window drawing the chat can start its call.
import { BOT_CALL_START_CHANNEL, type BotCallStart } from '../../shared/bots/bot-voice-call'
import { structuredAgentSessionHostTabId } from '../../shared/agent-session/view/structured-agent-session-host-tab-id'
import { getRuntimeDesktopSurface } from '../runtime/construction/runtime-desktop-surface'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

/** False when no live window shows the chat. */
export function startBotCallInChatWindow(
  runtime: Pick<OrcaRuntimeService, 'resolveWorkspaceIdentity' | 'windowOwnership'>,
  worktreeId: string,
  start: BotCallStart
): boolean {
  const surface = getRuntimeDesktopSurface()
  const windowKey = runtime.windowOwnership.groups.ownerOfTab(
    runtime.resolveWorkspaceIdentity(worktreeId),
    structuredAgentSessionHostTabId(start.sessionId)
  )
  const windowId = surface.windowIdOfKey?.(windowKey) ?? null
  return (
    windowId !== null &&
    surface.sendToWindow(windowId, BOT_CALL_START_CHANNEL, { ...start, worktreeId })
  )
}
