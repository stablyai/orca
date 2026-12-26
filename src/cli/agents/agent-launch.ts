import { AGENT_CONVERSATION_REFUSAL_CODES } from '#shared/agent-conversations/agent-conversation-contracts'
import type { CommandHandler } from '../dispatch/dispatch'
import {
  callAgentLaunch,
  formatAgentLaunch,
  getAgentLaunchCapabilities,
  parseCliAgent,
  readCliAgentLaunch,
  readRetryLaunchFlag,
  readSurfaceFlag
} from './agent-launch-request'
import {
  continuationAgent,
  formatContinuedAgentLaunch,
  prepareAgentLaunchContinuation,
  readContextFromFlag,
  RETRY_FIRST_ATTEMPT_HINT
} from './agent-launch-context-from'
import { getRequiredStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import {
  getRequiredWorktreeSelector,
  resolveCurrentWorktreeSelector
} from '../workspace-selection/workspace-selector'

export const AGENT_LAUNCH_HANDLERS: Record<string, CommandHandler> = {
  'agent launch': async ({ flags, client, cwd, json, rawArgs }) => {
    const contextFrom = readContextFromFlag(flags)
    // Only a hand-off may leave --agent out. Its --surface and --retry-launch are still checked before
    // any host call; --model and --effort once the source has named the agent.
    const explicit =
      contextFrom === undefined || flags.has('agent')
        ? readCliAgentLaunch(flags, parseCliAgent(getRequiredStringFlag(flags, 'agent')), {
            createsWorktree: false
          })
        : null
    if (explicit === null) {
      readSurfaceFlag(flags)
      readRetryLaunchFlag(flags)
    }
    // A hand-off names its target first, so the host can refuse a workspace on another host before anything starts.
    const named =
      contextFrom !== undefined && flags.has('worktree')
        ? await getRequiredWorktreeSelector(flags, 'worktree', cwd, client)
        : undefined
    const continued =
      contextFrom === undefined
        ? null
        : await prepareAgentLaunchContinuation(
            client,
            contextFrom,
            flags.has('retry-launch'),
            named
          )
    const launch =
      explicit ??
      readCliAgentLaunch(flags, continuationAgent(continued!.continuation), {
        createsWorktree: false
      })
    if (client.isRemote && !flags.has('worktree') && !continued) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Remote agent launch requires --worktree because the client cwd cannot identify a server worktree. Run `orca worktree ps --environment <host> --json` and pass --worktree id:<worktreeId>.'
      )
    }
    const selector = flags.get('worktree')
    if (continued && selector === undefined && !continued.continuation.worktreeId) {
      throw new RuntimeClientError(
        AGENT_CONVERSATION_REFUSAL_CODES.continuationNoWorkspace,
        `No record names the workspace agent ${continued.continuation.orcaSessionId} ran in. Pass --worktree <selector> for the new session.${flags.has('retry-launch') ? ` ${RETRY_FIRST_ATTEMPT_HINT}` : ''}`
      )
    }
    const current = selector === undefined || selector === 'active' || selector === 'current'
    const worktree =
      named ??
      (continued
        ? `id:${continued.continuation.worktreeId}`
        : current
          ? await resolveCurrentWorktreeSelector(cwd, client, { agent: launch.agent })
          : await getRequiredWorktreeSelector(flags, 'worktree', cwd, client))
    const capabilities = continued?.capabilities ?? (await getAgentLaunchCapabilities(client))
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
      continued
        ? { ...launch, prompt: { text: continued.continuation.prompt, delivery: 'submit' } }
        : launch,
      {
        target: { kind: 'existing', worktree },
        presentation: flags.get('focus') === true ? 'focused' : 'background'
      },
      capabilities,
      rawArgs
    )
    if (!continued) {
      printResult(result, json, formatAgentLaunch)
      return
    }
    const { orcaSessionId, agent, transcriptPath } = continued.continuation
    printResult(
      {
        ...result,
        result: { ...result.result, continuedFrom: { orcaSessionId, agent, transcriptPath } }
      },
      json,
      formatContinuedAgentLaunch
    )
  }
}
