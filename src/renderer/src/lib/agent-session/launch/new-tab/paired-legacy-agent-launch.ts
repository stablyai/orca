import { readHostAgentStartupSettings } from '@/runtime/agent-launch-settings/agent-launch-settings-transport'
import { resolveAgentStartupPlanInputs } from '../../../../../../shared/agent-launch/startup/agent-startup-plan-inputs'
import { sourceControlActionAgentArgs } from '../../../../../../shared/source-control/ai/recipes/source-control-action-launch-preferences'
import { readLaunchPermissionChoice } from '../../../../../../shared/agent-launch/permissions/tui-agent-permission-choice'
import { resolveHostAgentStartupShell } from '../../../../../../shared/shell/launch/windows-terminal-shell'
import { planLaunchAgentStartupPrompt } from '../prompt/launch-agent-startup-prompt-plan'
import type { LaunchAgentStartupPromptPlan } from '../prompt/launch-agent-startup-prompt-plan'
import { TUI_AGENT_CONFIG } from '../../../../../../shared/agent-launch/catalog/tui-agent-config'
import type { AgentStartupShell } from '../../../../../../shared/agent-launch/startup/tui-agent-startup-shell'
import type { TuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent'
import type { SessionOptionValue } from '../../../../../../shared/native-chat/input/native-chat-session-options'
import type { CreateWebRuntimeSessionTerminalArgs } from '@/runtime/hosted-terminals/creation/terminal-create-contracts'

type LegacyAgentLaunchResult = Pick<
  CreateWebRuntimeSessionTerminalArgs,
  'command' | 'env' | 'launchConfig' | 'startupCommandDelivery'
> & { agentPrompt?: string }

export function buildPairedLegacyAgentLaunch(args: {
  agent: TuiAgent
  agentArgs?: string | null
  actionAgentArgs?: string
  sessionOptions?: Readonly<Record<string, SessionOptionValue>>
  prompt: string
  promptDelivery: 'auto-submit' | 'draft' | 'submit-after-ready'
  hasPrompt: boolean
  environmentId: string | null
  pairingRevision?: number
  runtimeId?: string
  launchPlatform?: NodeJS.Platform
  launchShell?: AgentStartupShell
  submitFollowup?: boolean
  failureMessage: string
  startup: LaunchAgentStartupPromptPlan
  setStartup: (startup: LaunchAgentStartupPromptPlan) => void
  isCancelled?: () => boolean
  sameHost: () => boolean
  state?: { preparationCancelled: boolean }
  readStatus: () =>
    | {
        hostPlatform?: NodeJS.Platform
        terminalWindowsShell?: string | null
        gitBashAvailable?: boolean
      }
    | null
    | undefined
}) {
  const state = args.state ?? { preparationCancelled: false }
  let startup = args.startup
  const legacyAgentLaunch = async (): Promise<LegacyAgentLaunchResult> => {
    if (
      !Object.keys(args.sessionOptions ?? {}).length &&
      args.actionAgentArgs === undefined &&
      args.agentArgs === undefined &&
      (!args.hasPrompt || args.promptDelivery === 'auto-submit')
    ) {
      return args.hasPrompt && args.startup.pasteDraftAfterLaunch === null
        ? { agentPrompt: args.prompt }
        : {}
    }
    try {
      const owner = args.environmentId
        ? {
            environmentId: args.environmentId,
            pairingRevision: args.pairingRevision,
            runtimeId: args.runtimeId
          }
        : null
      const hostSettings = owner
        ? await readHostAgentStartupSettings(owner).catch((error: unknown) => {
            if (error instanceof Error && error.name === 'AbortError') {
              throw error
            }
            return null
          })
        : null
      if (args.isCancelled?.() || !args.sameHost()) {
        throw new DOMException('Agent launch cancelled', 'AbortError')
      }
      const status = args.readStatus()
      if (!hostSettings) {
        // Why: this desktop's launch settings must never build a command the paired host runs (#38866).
        throw new Error(args.failureMessage)
      }
      const platform = args.launchPlatform ?? status?.hostPlatform ?? 'linux'
      const shell =
        args.launchShell ??
        resolveHostAgentStartupShell({
          platform,
          isRemote: true,
          hostTerminalWindowsShell: status?.terminalWindowsShell,
          gitBashAvailable: status?.gitBashAvailable
        })
      const permissionMode = readLaunchPermissionChoice(args.sessionOptions)
      const authoredArgs =
        args.actionAgentArgs !== undefined
          ? sourceControlActionAgentArgs(
              {
                agentArgs: args.actionAgentArgs,
                ...(permissionMode
                  ? { launchPreferences: { agentId: args.agent, permissionMode } }
                  : {})
              },
              args.agent,
              hostSettings,
              shell
            )
          : args.agentArgs
      startup = planLaunchAgentStartupPrompt({
        base: resolveAgentStartupPlanInputs({
          agent: args.agent,
          settings: hostSettings,
          agentArgs: authoredArgs,
          sessionOptions: args.sessionOptions,
          platform,
          shell,
          isRemote: true
        }),
        prompt: args.prompt,
        promptDelivery: args.promptDelivery,
        submitFollowup: args.submitFollowup,
        isFollowupPath: TUI_AGENT_CONFIG[args.agent].promptInjectionMode === 'stdin-after-start'
      })
      args.setStartup(startup)
    } catch (error) {
      state.preparationCancelled = error instanceof Error && error.name === 'AbortError'
      throw error
    }
    if (args.isCancelled?.()) {
      state.preparationCancelled = true
      throw new DOMException('Agent launch cancelled', 'AbortError')
    }
    const plan = startup.startupPlan
    if (!plan) {
      throw new Error(args.failureMessage)
    }
    return {
      command: plan.launchCommand,
      env: plan.env,
      launchConfig: plan.launchConfig,
      startupCommandDelivery: plan.startupCommandDelivery
    }
  }
  return { legacyAgentLaunch, state }
}
