/** Choose prompt delivery from the built, quoted line: control bytes edit/submit, MAX_CANON truncates (1024 on macOS),
 * and cmd caps at 8191. Paste fallback requires launched-agent-foreground proof or it could reach an exited agent’s shell.
 * startup-line-typed-length.live-shell.test.ts measures real shells through the ready barrier, including config beyond its 1.5s cap;
 * only zsh preserved multiline input in both timings, with short individual lines. Long zsh lines still failed. */

import { TUI_AGENT_CONFIG } from '../catalog/tui-agent-config'
import {
  agentPromptRequiredForLaunch,
  buildAgentStartupPlan,
  type AgentStartupPlan
} from './tui-agent-startup'
import { hasControlByte } from '../../shell/launch/startup-command-submission'
import type { TuiAgent } from '../catalog/tui-agent'

export { hasControlByte }

/** Half of macOS MAX_CANON: a single typed line this long survived every canonical-mode write
 *  measured, and 1 KiB did not. Also the cap on each line of a multi-line one. */
export const TYPED_STARTUP_LINE_PROMPT_BUDGET_BYTES = 512

/** A multi-line line typed into zsh: the largest measured intact behind a late write (8 KiB). */
export const ZSH_MULTI_LINE_STARTUP_LINE_BUDGET_BYTES = 8192

const encoder = new TextEncoder()

function typedLineBytes(line: string): number {
  return encoder.encode(line).byteLength
}

export function startupLineCarriesPrompt(args: {
  agent: TuiAgent
  withPrompt: AgentStartupPlan | null
  /** The shell the line is typed into, when the host can name it before the spawn. */
  shellName?: string
  /** Whether the host can prove the launched agent holds its terminal before it pastes. */
  hostProvesAgentInFront: boolean
}): boolean {
  const { withPrompt } = args
  if (!withPrompt || withPrompt.followupPrompt !== null) {
    return false
  }
  // Without foreground proof, paste could reach an exited agent’s shell; retain the prompt on the line at any size.
  if (!args.hostProvesAgentInFront) {
    return true
  }
  // Hermes reads prompt env, so line length stays fixed; its env budget already rejected oversized input above.
  // env-carrier is the same shape: prompt rides the spawn environment, line is fixed-length.
  if (
    TUI_AGENT_CONFIG[args.agent].promptInjectionMode === 'hermes-query' ||
    TUI_AGENT_CONFIG[args.agent].promptInjectionMode === 'env-carrier'
  ) {
    return true
  }
  const line = withPrompt.launchCommand
  if (!hasControlByte(line)) {
    return typedLineBytes(line) <= TYPED_STARTUP_LINE_PROMPT_BUDGET_BYTES
  }
  return args.shellName === 'zsh' && zshReadsMultiLineWhole(line)
}

/** Early zsh paste still passes through the canonical per-line buffer; bash 3.2 lacks paste and early fish consumes it. */
function zshReadsMultiLineWhole(line: string): boolean {
  const lines = line.split('\n')
  return (
    lines.every(
      (part) =>
        !hasControlByte(part) && typedLineBytes(part) <= TYPED_STARTUP_LINE_PROMPT_BUDGET_BYTES
    ) && typedLineBytes(line) <= ZSH_MULTI_LINE_STARTUP_LINE_BUDGET_BYTES
  )
}

type StartupPlanInputs = Omit<
  Parameters<typeof buildAgentStartupPlan>[0],
  'prompt' | 'allowEmptyPromptLaunch'
>

/**
 * `workerAdapterModulePath` must ride through BOTH `buildAgentStartupPlan` calls: env-carrier
 * agents (doubao) fail-closed without it, so dropping it here silently downgraded worker starts
 * to a raw interactive launch that never carried the task. Hosts pass the real resolver's result.
 */
export function planStartupWithPromptCandidate(
  inputs: StartupPlanInputs,
  prompt: string,
  host: { shellName?: string; provesAgentInFront: boolean }
): { plan: AgentStartupPlan | null; promptCarried: boolean } {
  const workerAdapterModulePath = inputs.workerAdapterModulePath
  if (prompt.trim()) {
    const withPrompt = buildAgentStartupPlan({
      ...inputs,
      prompt,
      allowEmptyPromptLaunch: true,
      workerAdapterModulePath
    })
    if (
      startupLineCarriesPrompt({
        agent: inputs.agent,
        withPrompt,
        ...(host.shellName ? { shellName: host.shellName } : {}),
        hostProvesAgentInFront: host.provesAgentInFront
      })
    ) {
      return { plan: withPrompt, promptCarried: true }
    }
    // An env-carrier agent can only receive its task through the launch plan: an empty-prompt
    // plan would launch the CLI without the task while the caller still records it as carried.
    // Refuse instead, so the start fails before effects rather than silently dropping the task.
    if (withPrompt === null && agentPromptRequiredForLaunch(inputs.agent)) {
      return { plan: null, promptCarried: false }
    }
  }
  return {
    plan: buildAgentStartupPlan({
      ...inputs,
      prompt: '',
      allowEmptyPromptLaunch: true,
      workerAdapterModulePath
    }),
    promptCarried: false
  }
}
