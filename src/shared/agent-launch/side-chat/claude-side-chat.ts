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
import {
  isClaudeSideChatLaunchIntact,
  withoutClaudePermissionFlags
} from './claude-side-chat-permission'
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
  /** The parent's live mode, passed explicitly; unset when unreported or bypass, which nothing widens. */
  permissionMode?: string
}

/**
 * The parent's recorded launch under its live permission mode: the mode is passed explicitly, which
 * outranks `permissions.defaultMode` and the mode a resume restores, and the words the resume
 * planner will run lose their own permission flags. The built command is checked afterwards.
 */
function parentLaunchRecipe(
  parentSession: AgentProviderSessionMetadata,
  launchConfig: SleepingAgentLaunchConfig | undefined,
  claudeOverride: string | undefined,
  shell: AgentStartupShell
): ClaudeLaunchRecipe {
  const recipe = resolveResumeLaunchRecipe(launchConfig, 'claude', parentSession)
  const live = parentSession.permissionMode
  // Unreported: the fork resumes the parent's own launch and saved mode, as a resume of it would.
  if (!live || live === 'bypassPermissions') {
    return { ...recipe, claudeOverride }
  }
  // The planner runs the recorded command, else the override with the recorded args.
  const agentCommand = recipe.agentCommand?.trim()
  if (agentCommand) {
    return {
      ...recipe,
      agentCommand: withoutClaudePermissionFlags(agentCommand, shell),
      claudeOverride,
      permissionMode: live
    }
  }
  return {
    ...recipe,
    // Recorded args follow the `claude` the launch builder puts before them.
    agentArgs: withoutClaudePermissionFlags(`claude ${recipe.agentArgs ?? ''}`, shell).slice(
      'claude '.length
    ),
    claudeOverride:
      claudeOverride === undefined
        ? undefined
        : withoutClaudePermissionFlags(claudeOverride, shell),
    permissionMode: live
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
  const shell = resolveStartupShell(host.platform, host.liveShell)
  const recipe = parentLaunchRecipe(
    parentSession,
    args.launchConfig,
    settings?.agentCmdOverrides?.claude,
    shell
  )
  const { permissionMode, claudeOverride } = recipe
  const settingsJson = buildClaudeSideChatSettings()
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
      ...(permissionMode ? ['--permission-mode', permissionMode] : []),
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
  // Safe by construction: whatever the recorded launch held, the command that runs must fork as built.
  if (
    !isClaudeSideChatLaunchIntact(plan.launchCommand, shell, {
      parentId: parentSession.id,
      sideSessionId: args.sideSessionId,
      settings: settingsJson,
      ...(permissionMode ? { permissionMode } : {})
    })
  ) {
    return { refused: 'unreadable-permissions' }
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
