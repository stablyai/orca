import type { CommandHandler } from '../dispatch/dispatch'
import {
  callAgentLaunch,
  formatAgentLaunch,
  getAgentLaunchCapabilities,
  parseCliAgent,
  readCliAgentLaunch,
  readCliCustomTerminalLaunch,
  resolveCliCustomTerminalAgentId
} from './agent-launch-request'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { getRequiredStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import {
  getRequiredWorktreeSelector,
  resolveCurrentWorktreeSelector
} from '../workspace-selection/workspace-selector'

export const AGENT_LAUNCH_HANDLERS: Record<string, CommandHandler> = {
  'agent launch': async ({ flags, client, cwd, json, rawArgs }) => {
    const rawAgent = getRequiredStringFlag(flags, 'agent')
    if (!isTuiAgent(rawAgent)) {
      if (client.isRemote && !flags.has('worktree')) {
        throw new RuntimeClientError(
          'invalid_argument',
          'Remote agent launch requires --worktree because the client cwd cannot identify a server worktree. Run `orca worktree ps --environment <host> --json` and pass --worktree id:<worktreeId>.'
        )
      }
      const selector = flags.get('worktree')
      const current = selector === undefined || selector === 'active' || selector === 'current'
      const worktree = current
        ? await resolveCurrentWorktreeSelector(cwd, client)
        : await getRequiredWorktreeSelector(flags, 'worktree', cwd, client)
      const { prompt } = readCliCustomTerminalLaunch(flags)
      const capabilities = await getAgentLaunchCapabilities(client)
      const resolved = await resolveCliCustomTerminalAgentId(client, rawAgent, capabilities)
      const reply = await client.call('customTerminalAgent.launch', {
        customAgentId: resolved.id,
        worktree,
        surface: 'terminal',
        ...(prompt !== undefined ? { prompt } : {}),
        presentation: flags.get('focus') === true ? 'focused' : 'background'
      })
      const summary = {
        customAgentId: resolved.id,
        label: resolved.label,
        handle: reply.result.terminal.handle,
        tabId: reply.result.terminal.tabId ?? null,
        worktreeId: reply.result.terminal.worktreeId,
        ...(reply.result.terminal.warning ? { warning: reply.result.terminal.warning } : {}),
        surface: 'terminal' as const
      }
      printResult(
        { ...reply, result: summary },
        json,
        (value) =>
          `Started custom terminal agent ${value.label} (${value.customAgentId}) in terminal ${value.handle}.${value.warning ? `\nwarning: ${value.warning}` : ''}`
      )
      return
    }
    const launch = readCliAgentLaunch(flags, parseCliAgent(rawAgent), {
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
    const capabilities = await getAgentLaunchCapabilities(client)
    if (!capabilities) {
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
    const result = await callAgentLaunch(
      client,
      launch,
      {
        target: { kind: 'existing', worktree },
        presentation: flags.get('focus') === true ? 'focused' : 'background'
      },
      capabilities,
      rawArgs
    )
    printResult(result, json, formatAgentLaunch)
  }
}
