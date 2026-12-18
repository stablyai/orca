import type {
  AgentProviderSessionMetadata,
  SleepingAgentLaunchConfig
} from '../../agent-session/lifecycle/agent-session-resume'
import { buildAiVaultResumeShellCommand } from '../../ai-vault/resume/ai-vault-resume-command'
import type {
  AiVaultResumeHostShell,
  AiVaultResumeLaunchSettings
} from '../../ai-vault/resume/ai-vault-resume-startup'
import { resolveResumeLaunchRecipe } from '../choices/resume-launch-recipe'
import { withoutClaudePermissionFlags } from './claude-side-chat-permission'
import { buildAgentResumeStartupPlan } from '../startup/tui-agent-resume-startup'
import { resolveStartupShell, type AgentStartupShell } from '../startup/tui-agent-startup-shell'
import { isClaudeSideChatSessionId } from './claude-side-chat-session-id'
import { SIDE_CHAT_CONTEXT, type SideChatLaunch } from './side-chat'

export {
  createClaudeSideChatSessionId,
  isClaudeSideChatSessionId
} from './claude-side-chat-session-id'

/** Settings for the forked process: no transcript on disk, and the boundary injected as hidden context on fork start. */
export function buildClaudeSideChatSettings(): string {
  const hookOutput = JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'SessionStart',
      additionalContext: SIDE_CHAT_CONTEXT
    }
  })
  return JSON.stringify({
    env: { CLAUDE_CODE_SKIP_PROMPT_HISTORY: '1' },
    hooks: {
      SessionStart: [
        { matcher: 'fork', hooks: [{ type: 'command', command: `echo '${hookOutput}'` }] }
      ]
    }
  })
}

const CLAUDE_MODEL_ARG_PATTERN = /^[A-Za-z0-9][\w.:@/[\]-]*$/

export function buildClaudeSideChatForkArgs(args: {
  sideSessionId: string
  effort?: string | null
  model?: string | null
  draftPrompt?: string | null
}): string[] {
  const model = args.model?.trim()
  const draft = args.draftPrompt?.trim() ? args.draftPrompt : null
  return [
    '--session-id',
    args.sideSessionId,
    '--settings',
    buildClaudeSideChatSettings(),
    // Fork argv omits the effort that plain resume replays; the side chat keeps the parent's.
    ...(args.effort ? ['--effort', args.effort] : []),
    ...(model && CLAUDE_MODEL_ARG_PATTERN.test(model) ? ['--model', model] : []),
    ...(draft ? ['--prefill', draft] : [])
  ]
}

type ClaudeLaunchRecipe = {
  agentArgs?: string | null
  agentEnv?: Record<string, string>
  agentCommand?: string | null
  claudeOverride?: string
  permissionArgs: string[]
}

/**
 * The parent's recorded launch, under its live permission mode: a side chat never runs with more
 * permission than the conversation it forks. Null when a recorded or configured command carries a
 * permission flag that cannot be removed with certainty.
 */
function parentLaunchRecipe(
  parentSession: AgentProviderSessionMetadata,
  launchConfig: SleepingAgentLaunchConfig | undefined,
  claudeOverride: string | undefined,
  shell: AgentStartupShell
): ClaudeLaunchRecipe | null {
  const recipe = resolveResumeLaunchRecipe(launchConfig, 'claude', parentSession)
  const live = parentSession.permissionMode
  // Bypass is the widest mode, so the recorded launch already matches it.
  if (!live || live === 'bypassPermissions') {
    return { ...recipe, claudeOverride, permissionArgs: [] }
  }
  const strip = (text: string | null | undefined, prefix = ''): string | null | undefined => {
    if (!text?.trim()) {
      return text
    }
    const stripped = withoutClaudePermissionFlags(`${prefix}${text}`, shell)
    return stripped === null ? null : stripped.slice(prefix.length)
  }
  const agentCommand = strip(recipe.agentCommand)
  // Recorded args follow the `claude` the launch builder puts before them.
  const agentArgs = strip(recipe.agentArgs, 'claude ')
  const override = strip(claudeOverride)
  if (agentCommand === null || agentArgs === null || override === null) {
    return null
  }
  return {
    ...recipe,
    agentCommand,
    agentArgs,
    claudeOverride: override ?? undefined,
    // Hooks report Claude's implicit mode as `default`, which is no --permission-mode value.
    permissionArgs: live === 'default' ? [] : ['--permission-mode', live]
  }
}

/** The side chat runs where the parent's agent ran, with the parent's own launch. */
export function buildClaudeSideChatStartup(args: {
  parentSession: AgentProviderSessionMetadata
  /** The parent pane's recorded launch; undefined when it has none. */
  launchConfig: SleepingAgentLaunchConfig | undefined
  sideSessionId: string
  host: Pick<AiVaultResumeHostShell, 'platform' | 'liveShell'>
  settings: AiVaultResumeLaunchSettings | null | undefined
  model?: string | null
  draftPrompt?: string | null
}): SideChatLaunch | null {
  const { parentSession, host, settings } = args
  if (parentSession.key !== 'session_id' || isClaudeSideChatSessionId(parentSession.id)) {
    return null
  }
  const recipe = parentLaunchRecipe(
    parentSession,
    args.launchConfig,
    settings?.agentCmdOverrides?.claude,
    resolveStartupShell(host.platform, host.liveShell)
  )
  if (!recipe) {
    return { refused: 'unreadable-permissions' }
  }
  const { permissionArgs, claudeOverride } = recipe
  const plan = buildAgentResumeStartupPlan({
    agent: 'claude',
    providerSession: parentSession,
    cmdOverrides: {
      ...settings?.agentCmdOverrides,
      ...(claudeOverride !== undefined ? { claude: claudeOverride } : {})
    },
    platform: host.platform,
    shell: host.liveShell,
    agentArgs: recipe.agentArgs,
    agentEnv: recipe.agentEnv,
    agentCommand: recipe.agentCommand,
    resumeInLaunchCwd: true,
    fork: true,
    forkArgs: [
      ...permissionArgs,
      ...buildClaudeSideChatForkArgs({
        sideSessionId: args.sideSessionId,
        effort: parentSession.effort,
        model: args.model,
        draftPrompt: args.draftPrompt
      })
    ]
  })
  if (!plan) {
    return null
  }
  const env = plan.env && Object.keys(plan.env).length > 0 ? plan.env : undefined
  return {
    command: buildAiVaultResumeShellCommand({
      resumeCommand: plan.launchCommand,
      cwd: parentSession.cwd?.trim() || null,
      platform: host.platform,
      shell: host.liveShell
    }),
    ...(env ? { env } : {})
  }
}
