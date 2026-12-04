import {
  resolvedTuiAgentArgsBypassPermissions,
  type AgentLaunchProfileSettings
} from '../../../../../shared/agent-launch/choices/tui-agent-launch-defaults'
import {
  ANTIGRAVITY_ORCHESTRATION_BYPASS_COMMANDS,
  antigravityOrchestrationSandboxBypassRule,
  windowsSandboxCliEscalationRule
} from '../../../../../shared/cli/windows-sandbox-cli-escalation'
import { buildWindowsDispatchBriefPointer } from '../../../../../shared/orchestration/workers/dispatch-brief-pointer'

export type WindowsDispatchBriefSandboxHint = 'windows-codex' | 'antigravity'

const ANTIGRAVITY_BRIEF_BYPASS_COMMANDS = [
  'brief',
  ...ANTIGRAVITY_ORCHESTRATION_BYPASS_COMMANDS
] as const

const BRIEF_POINTER_CLIS = ['orca', 'orca-dev', 'orca-ide'] as const

/** Exact sandbox hint sentence appended to a Windows brief pointer for `cli` and `sandboxHint`. */
export function windowsDispatchBriefPointerSandboxHintText(
  cli: (typeof BRIEF_POINTER_CLIS)[number],
  sandboxHint: WindowsDispatchBriefSandboxHint
): string {
  return sandboxHint === 'windows-codex'
    ? windowsSandboxCliEscalationRule(cli, 'worker_done')
    : antigravityOrchestrationSandboxBypassRule(cli, ANTIGRAVITY_BRIEF_BYPASS_COMMANDS)
}

/** Exact set of trailing sandbox hint sentences main-process pointer matchers may accept. */
export const WINDOWS_DISPATCH_BRIEF_POINTER_ALLOWED_HINTS: readonly string[] =
  BRIEF_POINTER_CLIS.flatMap((cli) => [
    windowsDispatchBriefPointerSandboxHintText(cli, 'windows-codex'),
    windowsDispatchBriefPointerSandboxHintText(cli, 'antigravity')
  ])

/** Emit a sandbox hint only for agents that need one on Windows and are not running on Full access. */
export function resolveWindowsBriefPointerSandboxHint(args: {
  agent?: string | null
  runsInAntigravity?: boolean
  settings?: AgentLaunchProfileSettings | null
}): WindowsDispatchBriefSandboxHint | undefined {
  const effectiveAgent = args.runsInAntigravity ? 'antigravity' : args.agent
  if (effectiveAgent !== 'codex' && effectiveAgent !== 'antigravity') {
    return undefined
  }
  if (resolvedTuiAgentArgsBypassPermissions(effectiveAgent, args.settings, 'win32')) {
    return undefined
  }
  return effectiveAgent === 'antigravity' ? 'antigravity' : 'windows-codex'
}

/** Build the single-line Windows brief pointer, optionally appending the reused sandbox sentence. */
export function buildWindowsDispatchBriefPointerWithHint(
  dispatchId: string,
  cli: (typeof BRIEF_POINTER_CLIS)[number] = 'orca',
  sandboxHint?: WindowsDispatchBriefSandboxHint
): string {
  const base = buildWindowsDispatchBriefPointer(dispatchId, cli)
  return sandboxHint
    ? `${base} ${windowsDispatchBriefPointerSandboxHintText(cli, sandboxHint)}`
    : base
}
