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
  readCliAgentLaunch
} from './agent-launch-request'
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
