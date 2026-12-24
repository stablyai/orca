import type { AgentHookSource } from './transport/agent-hook-relay'
import {
  readPathFromKeys,
  type AgentProviderSessionMetadata
} from '../agent-session/lifecycle/agent-session-resume'

/** The folder the pane's agent started in. Claude/Codex/Freehand hooks report it (Cursor's cwd is a shell command's). */
export function readAgentCwd(
  source: AgentHookSource,
  eventName: unknown,
  hookPayload: Record<string, unknown>,
  continued: AgentProviderSessionMetadata | undefined
): string | undefined {
  if (source !== 'claude' && source !== 'codex' && source !== 'freehand') {
    return undefined
  }
  const reported = readPathFromKeys(hookPayload, ['cwd'])
  if (source === 'codex') {
    return continued?.cwd ?? reported
  }
  if (source === 'freehand') {
    // on_session_start fires once per Freehand process (new or --resume), so a relaunch in another folder updates cwd.
    return eventName === 'on_session_start'
      ? (reported ?? continued?.cwd)
      : (continued?.cwd ?? reported)
  }
  // Only SessionStart names Claude's launch folder; later hooks follow its Bash tool's `cd`.
  if (hookPayload.hook_event_name !== 'SessionStart') {
    return continued?.cwd
  }
  // A new process runs where it reports, even when its launch seed recorded another folder.
  return hookPayload.source === 'startup' || hookPayload.source === 'resume'
    ? (reported ?? continued?.cwd)
    : (continued?.cwd ?? reported)
}
