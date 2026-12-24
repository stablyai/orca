import type { CommandHandler } from '../dispatch/dispatch'
import {
  callAgentLaunch,
  formatAgentLaunch,
  getAgentLaunchStatus,
  parseCliAgent,
  readCliAgentLaunch
} from './agent-launch-request'
import { getRequiredStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { groupCreatedTab, readGroupFlag, requireTabGroupSupport } from '../terminals/tab-group-cli'
import { RuntimeClientError } from '../runtime/connection/types'
import {
  getRequiredWorktreeSelector,
  resolveCurrentWorktreeSelector
} from '../workspace-selection/workspace-selector'

export const AGENT_LAUNCH_HANDLERS: Record<string, CommandHandler> = {
  'agent launch': async ({ flags, client, cwd, json, rawArgs }) => {
    const launch = readCliAgentLaunch(flags, parseCliAgent(getRequiredStringFlag(flags, 'agent')), {
      createsWorktree: false
    })
    if (client.isRemote && !flags.has('worktree')) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Remote agent launch requires --worktree because the client cwd cannot identify a server worktree. Run `orca worktree ps --environment <host> --json` and pass --worktree id:<worktreeId>.'
      )
    }
    const selector = flags.get('worktree')
    const current = selector === undefined || selector === 'active' || selector === 'current'
    const worktree = current
      ? await resolveCurrentWorktreeSelector(cwd, client, { agent: launch.agent })
      : await getRequiredWorktreeSelector(flags, 'worktree', cwd, client)
    const group = readGroupFlag(flags)
    const status = await getAgentLaunchStatus(client)
    if (!status) {
      if (launch.operationId) {
        throw new RuntimeClientError(
          'agent_session_operation_unknown',
          'This host cannot replay the earlier launch. Return to the original execution host; do not retry without --retry-launch.'
        )
      }
      throw new RuntimeClientError(
        'incompatible_runtime',
        'This Orca host cannot start agents from the CLI. Update Orca on the execution host.'
      )
    }
    const { capabilities } = status
    if (group !== undefined) {
      requireTabGroupSupport(capabilities)
    }
    const result = await callAgentLaunch(
      client,
      launch,
      {
        target: { kind: 'existing', worktree },
        presentation: flags.get('focus') === true ? 'focused' : 'background'
      },
      capabilities,
      rawArgs,
      // --group was checked on this runtime; a local launch must not reach another.
      group !== undefined ? status.runtimeId : undefined
    )
    if (group === undefined) {
      printResult(result, json, formatAgentLaunch)
      return
    }
    const { outcome } = result.result
    const tabGroup = await groupCreatedTab(
      client,
      flags,
      outcome.kind === 'structured'
        ? { sessionId: outcome.sessionId }
        : { terminal: outcome.handle },
      group
    )
    printResult(
      { ...result, result: { ...result.result, tabGroup } },
      json,
      (value) => `${formatAgentLaunch(value)}\ngroup: ${tabGroup.group}`
    )
  }
}
