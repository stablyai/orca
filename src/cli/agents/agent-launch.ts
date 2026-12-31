import {
  readWorkspaceAccountPinFlag,
  saveWorkspaceAccountPin
} from '../accounts/workspace-account-pin-flag'
import type { CommandHandler } from '../dispatch/dispatch'
import {
  callAgentLaunch,
  formatAgentLaunch,
  getAgentLaunchCapabilities,
  parseCliAgent,
  readCliAgentLaunch,
  readCliCustomCliLaunch
} from './agent-launch-request'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { AGENT_LAUNCH_CUSTOM_CLI_RUNTIME_CAPABILITY } from '#shared/agent-launch/contracts/agent-launch-runtime-capability'
import { getRequiredStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError, RuntimeRpcFailureError } from '../runtime/connection/types'
import {
  getRequiredWorktreeSelector,
  resolveCurrentWorktreeSelector
} from '../workspace-selection/workspace-selector'

export const AGENT_LAUNCH_HANDLERS: Record<string, CommandHandler> = {
  'agent launch': async (ctx) => {
    const { flags, client, cwd, json, rawArgs } = ctx
    const rawAgent = getRequiredStringFlag(flags, 'agent')
    if (!isTuiAgent(rawAgent)) {
      const { prompt } = readCliCustomCliLaunch(flags)
      if (flags.has('account')) {
        throw new RuntimeClientError(
          'invalid_argument',
          '--account works with --agent claude or codex, not custom CLI agents. Nothing was changed.'
        )
      }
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
      const capabilities = await getAgentLaunchCapabilities(client)
      if (!capabilities?.includes(AGENT_LAUNCH_CUSTOM_CLI_RUNTIME_CAPABILITY)) {
        throw new RuntimeClientError(
          'incompatible_runtime',
          'This Orca host cannot launch custom CLI agents from the CLI. Update Orca on the execution host.'
        )
      }
      const reply = await client.call('customCliAgent.launch', {
        agent: rawAgent,
        worktree,
        ...(prompt !== undefined ? { prompt } : {}),
        presentation: flags.get('focus') === true ? 'focused' : 'background'
      })
      const warning = [reply.result.terminal.warning, reply.result.warning]
        .filter((entry): entry is string => Boolean(entry))
        .join('\n')
      const summary = {
        customAgentId: reply.result.customAgentId,
        name: reply.result.customAgentName,
        handle: reply.result.terminal.handle,
        tabId: reply.result.terminal.tabId ?? null,
        worktreeId: reply.result.terminal.worktreeId,
        surface: 'terminal' as const,
        ...(reply.result.promptDelivered !== undefined
          ? { promptDelivered: reply.result.promptDelivered }
          : {}),
        ...(warning ? { warning } : {})
      }
      printResult(
        { ...reply, result: summary },
        json,
        (value) =>
          `Started custom CLI agent ${value.name} (${value.customAgentId}) in terminal ${value.handle}.${value.warning ? `\nwarning: ${value.warning}` : ''}`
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
    // A replay neither saves nor sends the pin, so it must not need the account to still exist.
    const accountPin =
      capabilities && !launch.operationId
        ? await readWorkspaceAccountPinFlag(ctx, launch.agent)
        : undefined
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
    const savesPin = Boolean(accountPin && !launch.operationId)
    if (accountPin && savesPin) {
      await saveWorkspaceAccountPin(client, worktree, accountPin)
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
    ).catch((error: unknown) => {
      // The pin was its own request, so a failed launch leaves it saved; say so.
      if (!savesPin || !(error instanceof Error)) {
        throw error
      }
      const note = ` The workspace's --account choice was saved before the launch and stays in effect.`
      if (error instanceof RuntimeRpcFailureError) {
        // --json renders the response, so the note must reach it with the code and recovery data.
        const { response } = error
        throw new RuntimeRpcFailureError({
          ...response,
          error: { ...response.error, message: response.error.message + note }
        })
      }
      error.message += note
      throw error
    })
    printResult(result, json, formatAgentLaunch)
  }
}
