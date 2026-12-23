import { agentLaunchQuotingShell } from '../../../shared/agent-launch/startup/agent-launch-runtime'
import { isTuiAgent } from '../../../shared/agent-launch/catalog/tui-agent-config'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { nameLocalTypedLineShell } from '../../runtime/terminal/launch/agent-launch-typed-line-shell'
import { BrokerRefusal, type BrokerAnswer, type BrokerOperation } from './broker-request'

type LaunchOperation = Extract<BrokerOperation, { kind: 'launch' }>

const POSIX_SHELLS = new Set(['zsh', 'bash', 'sh', 'dash', 'ksh'])

/**
 * Runs in the agent's own shell once that shell has read the person's profile, and only lets the
 * agent start when nothing that looks like a credential is left.
 */
export function cleaningPrefix(
  shell: ReturnType<typeof agentLaunchQuotingShell>,
  posixShell: string | undefined,
  scripts: LaunchOperation['scripts']
): string {
  if (shell === 'powershell') {
    // It throws when something is left, which also ends the line it was started from.
    return `. '${scripts.powershell.replaceAll("'", "''")}'; `
  }
  if (shell === 'posix' && posixShell && POSIX_SHELLS.has(posixShell)) {
    return `. '${scripts.posix.replaceAll("'", `'\\''`)}' && `
  }
  throw new BrokerRefusal(
    'Quibo cannot take the credentials out of this kind of shell, so it did not start the agent. Use zsh, bash or PowerShell.'
  )
}

export async function launchCleanAgent(
  runtime: OrcaRuntimeService,
  { agent, prompt, env, scripts, worktreeId: selector }: LaunchOperation
): Promise<BrokerAnswer> {
  if (!isTuiAgent(agent)) {
    throw new BrokerRefusal('Quibo does not know this agent.')
  }
  const workspace = await runtime.resolveTerminalWorkspaceLaunchScope(selector)
  if (workspace.connectionId) {
    throw new BrokerRefusal('Quibo cannot start this agent on another computer over SSH.')
  }
  let carried = false
  const {
    startupAgent: _agent,
    startupPrompt: _prompt,
    onStartupPromptCarry: _carry,
    ...planned
  } = await runtime.planAgentPaneLaunch(workspace.id, {
    startupAgent: agent,
    startupPrompt: prompt,
    onStartupPromptCarry: (rode) => (carried = rode),
    launchSource: 'cli'
  })
  const { command, launchConfig, launchRuntime } = planned
  if (!command || !launchConfig || !launchRuntime || launchRuntime.platform !== process.platform) {
    throw new BrokerRefusal('Quibo cannot start this agent with a cleaned environment here.')
  }
  const prefix = cleaningPrefix(
    agentLaunchQuotingShell(launchRuntime),
    nameLocalTypedLineShell({
      isRemote: false,
      ...(launchRuntime.pty.shellOverride ? { shellOverride: launchRuntime.pty.shellOverride } : {})
    }),
    scripts
  )
  const { QUIBO_SESSION_TOKEN: _token, ...withoutToken } = env
  const terminal = await runtime.createTerminal(`id:${workspace.id}`, {
    ...planned,
    command: `${prefix}${command}`,
    // Orca starts the agent from this again after a restart, and keeps it on disk: no token in it.
    launchConfig: {
      ...launchConfig,
      agentCommand: `${prefix}${launchConfig.agentCommand ?? `${agent} ${launchConfig.agentArgs}`.trim()}`,
      agentEnv: { ...launchConfig.agentEnv, ...withoutToken }
    },
    env: { ...planned.env, ...env },
    viewMode: 'terminal',
    presentation: 'background',
    wslUserAct: true
  })
  const delivered = carried
    ? true
    : await runtime.deliverStartupFollowup(
        terminal.handle,
        { agent, prompt },
        { agentLaunch: true, terminalCreation: terminal }
      )
  return {
    ok: true,
    output: JSON.stringify({
      handle: terminal.handle,
      paneKey: terminal.paneKey,
      worktreeId: workspace.id,
      prompt: { outcome: delivered ? 'handed-to-terminal' : 'not-delivered' }
    })
  }
}
