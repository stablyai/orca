import { isStructuredWorkerHandle } from '../../../../shared/orchestration/workers/structured-worker-handle'
import type { CodexStructuredLaunch } from '../session-lifecycle/codex-structured-session-state'

export function shouldAttachOrcaChat(launch: {
  botChat?: boolean
  ephemeral?: boolean
  commandEnv?: Record<string, string>
}): boolean {
  return (
    !launch.ephemeral &&
    (launch.botChat === true || isStructuredWorkerHandle(launch.commandEnv?.ORCA_TERMINAL_HANDLE))
  )
}

// An Orca opened from a Codex shell can inherit the outer app's identity. Let the
// app-server identify the parent and its attached chats.
export function withOrcaChatOriginator(launch: CodexStructuredLaunch): CodexStructuredLaunch {
  if (!shouldAttachOrcaChat(launch)) {
    return launch
  }
  const env = { ...launch.env }
  delete env.CODEX_INTERNAL_ORIGINATOR_OVERRIDE
  return {
    ...launch,
    env,
    envToDelete: [...new Set([...(launch.envToDelete ?? []), 'CODEX_INTERNAL_ORIGINATOR_OVERRIDE'])]
  }
}
