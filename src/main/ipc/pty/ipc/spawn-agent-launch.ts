import { randomUUID } from 'node:crypto'
import { agentLaunchTokenFor } from '../../../agent-launch/agent-launch-token'
import { beginPaneAgentLaunch } from '../../../agent-launch/pane-agent-launch-lifecycle'
import type { TerminalLaunchesPart } from '../../../runtime/terminal/launch/terminal-launches-part'
import { resolveEarlyPaneKey } from './spawn-begin'
import type { PtyIpcSpawnState } from './spawn-state'
import type { PtySpawnIpcArgs } from '../spawn/spawn-types'
import { isLaunchConfigClaudeAccountId } from '#shared/claude/project-claude-account-preference'

/** Keeps the pane's own account choice, such as a retry on the active account, over the plan. */
function withRequestedClaudeAccount(
  planned: PtySpawnIpcArgs['launchConfig'],
  requested: PtySpawnIpcArgs['launchConfig']
): PtySpawnIpcArgs['launchConfig'] {
  // Why checked: launchConfig is untrusted IPC JSON.
  const accountId = requested?.claudeAccountId
  return planned && isLaunchConfigClaudeAccountId(accountId)
    ? { ...planned, claudeAccountId: accountId }
    : planned
}

function withPlannedLaunch(
  args: PtySpawnIpcArgs,
  planned: Awaited<ReturnType<TerminalLaunchesPart['planAgentPaneLaunch']>>
): PtySpawnIpcArgs {
  const {
    agentLaunch: _launch,
    command: _command,
    launchConfig: _config,
    launchAgent: _agent,
    startupCommandDelivery: _delivery,
    telemetry: _telemetry,
    ...pane
  } = args
  const launchConfig = withRequestedClaudeAccount(planned.launchConfig, args.launchConfig)
  const launchToken = agentLaunchTokenFor(
    {
      launchConfig,
      ...(typeof args.launchToken === 'string' ? { launchToken: args.launchToken } : {})
    },
    randomUUID
  )
  return {
    ...pane,
    command: planned.command,
    ...(planned.env || launchToken
      ? {
          env: {
            ...args.env,
            ...planned.env,
            ...(launchToken ? { ORCA_AGENT_LAUNCH_TOKEN: launchToken } : {})
          }
        }
      : {}),
    ...(launchToken ? { launchToken } : {}),
    ...(launchConfig ? { launchConfig } : {}),
    ...(planned.launchAgent ? { launchAgent: planned.launchAgent } : {}),
    ...(args.connectionId && args.startupCommandDelivery
      ? { startupCommandDelivery: args.startupCommandDelivery }
      : planned.startupCommandDelivery
        ? { startupCommandDelivery: planned.startupCommandDelivery }
        : {}),
    ...(planned.telemetry ? { telemetry: planned.telemetry } : {})
  }
}

export async function planPaneAgentLaunch(ctx: PtyIpcSpawnState): Promise<void> {
  const { args, deps } = ctx
  // Adopting a live pane owner also adopts its already-running agent.
  if (args.agentLaunch === undefined || ctx.earlyStablePaneOwner) {
    return
  }
  const { launch, worktree, options, sessionOptions } = await beginPaneAgentLaunch({
    runtime: deps.runtime,
    store: deps.store,
    worktreeId: args.worktreeId,
    paneKey: resolveEarlyPaneKey(args),
    request: args.agentLaunch,
    onTracked: (launch) => {
      ctx.paneAgentLaunch = launch
    }
  })
  const planned = await launch.runtime.parts.launches.planAgentPaneLaunch(
    worktree,
    options,
    sessionOptions
  )
  launch.launchRuntime = planned.launchRuntime
  ctx.startupFollowup = planned.startupFollowup
  ctx.launchSessionOptions = planned.appliedSessionOptions
  ctx.args = withPlannedLaunch(args, planned)
}
