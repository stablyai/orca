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
export function withOrcaChatOriginator(
  launch: CodexStructuredLaunch,
  platform: NodeJS.Platform = process.platform
): CodexStructuredLaunch {
  if (!shouldAttachOrcaChat(launch)) {
    return launch
  }
  const env = { ...launch.env }
  const remove = new Set([...(launch.envToDelete ?? []), 'CODEX_INTERNAL_ORIGINATOR_OVERRIDE'])
  if (platform === 'win32') {
    // Node passes the first sorted spelling to a Windows child. Give the server and parent cache
    // one spelling, and prevent a deleted key from coming back through an inherited alias.
    const aliases = Object.keys(env)
      .filter((key) => key.toUpperCase() === 'CODEX_HOME')
      .sort()
    const home = aliases[0] === undefined ? undefined : env[aliases[0]]
    for (const key of aliases) {
      delete env[key]
    }
    if ([...remove].some((key) => key.toUpperCase() === 'CODEX_HOME')) {
      remove.add('CODEX_HOME')
    } else if (home !== undefined) {
      env.CODEX_HOME = home
    }
    for (const key of Object.keys(env)) {
      if (key.toUpperCase() === 'CODEX_INTERNAL_ORIGINATOR_OVERRIDE') {
        delete env[key]
      }
    }
  } else {
    delete env.CODEX_INTERNAL_ORIGINATOR_OVERRIDE
  }
  return {
    ...launch,
    env,
    envToDelete: [...remove]
  }
}
