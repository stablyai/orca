import type {
  AgentProviderSessionMetadata,
  SleepingAgentLaunchConfig
} from '../../agent-session/lifecycle/agent-session-resume'
import type { TuiAgent } from '../catalog/tui-agent'
import { YOLO_TUI_AGENT_ARGS } from '../permissions/tui-agent-permissions'
import type { AgentLaunchProfileSettings } from './tui-agent-launch-defaults'

const CLAUDE_BYPASS_ARGS = YOLO_TUI_AGENT_ARGS.claude ?? ''

/**
 * Replay the recorded recipe; without one, no settings Arguments/env, only a reported bypass (#29898).
 * Current-settings env is an overlay input, never a default: callers on the agent's own host pass
 * `launchSettings` so configured `agentDefaultEnv` (proxies) reaches restored sessions, with the
 * recorded entry winning so replay stays deterministic (#74184). Host-authority rebuilds omit it and
 * stay pinned to their recording.
 */
export function resolveResumeLaunchRecipe(
  launchConfig: SleepingAgentLaunchConfig | undefined,
  agent: TuiAgent,
  providerSession: AgentProviderSessionMetadata | null | undefined,
  launchSettings?: {
    settings?: AgentLaunchProfileSettings | null
    platform?: NodeJS.Platform | null
  }
): SleepingAgentLaunchConfig {
  const settings = launchSettings?.settings
  // Permission-derived env keys are a fresh-launch plane; a resume replays its recording's
  // permission, so overlays must not widen it (GOOSE_MODE/DSH_PERMISSION_MODE). Overlay the
  // configured string entries directly instead of the whole launch env: permission defaults
  // ride the typed-permission path and never belong in a replay, while user-configured env
  // (proxies) still reaches resumes that dropped or predate it.
  const configuredOwn = Object.entries(settings?.agentDefaultEnv?.[agent] ?? {}).filter(
    (entry): entry is [string, string] => typeof entry[1] === 'string'
  )
  const overlayEnv = launchSettings ? Object.fromEntries(configuredOwn) : undefined
  if (!launchConfig) {
    // Why Claude only: its hooks are the ones that report a root agent's permission mode.
    const bypass = agent === 'claude' && providerSession?.permissionMode === 'bypassPermissions'
    return { agentArgs: bypass ? CLAUDE_BYPASS_ARGS : '', agentEnv: overlayEnv ?? {} }
  }
  // Windows env names are case-insensitive: a configured case variant of a recorded key would
  // reach the child and overwrite the recording by insertion order, so keep the recording alone.
  const overlay =
    launchSettings?.platform === 'win32' && overlayEnv
      ? Object.fromEntries(
          Object.entries(overlayEnv).filter(
            ([name]) =>
              !Object.keys(launchConfig.agentEnv).some(
                (recorded) => recorded.toLowerCase() === name.toLowerCase()
              )
          )
        )
      : overlayEnv
  return {
    agentArgs: launchConfig.agentArgs,
    agentEnv: overlay ? { ...overlay, ...launchConfig.agentEnv } : launchConfig.agentEnv,
    ...(launchConfig.agentCommand ? { agentCommand: launchConfig.agentCommand } : {}),
    ...(launchConfig.ompResumeFilePath
      ? { ompResumeFilePath: launchConfig.ompResumeFilePath }
      : {}),
    ...(launchConfig.forkParentSessionId
      ? { forkParentSessionId: launchConfig.forkParentSessionId }
      : {})
  }
}
