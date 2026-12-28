import type {
  OrcadManagedCancelStopResult,
  OrcadManagedDeployResult,
  OrcadManagedForgetResult,
  OrcadManagedRecoveryResult,
  OrcadManagedRollbackResult,
  OrcadManagedRuntimeStatus,
  OrcadManagedStopResult
} from '../../shared/remote-runtime/orcad-lifecycle/orcad-managed-runtime'
import {
  ORCAD_RECOVERY_CHANGED_STATE_CODE,
  ORCAD_UPDATE_LEGACY_CHATS_CODE,
  isOrcadUncountedTerminalsDeferral,
  isOrcadUpdateChatsDeferral
} from '../../shared/remote-runtime/orcad-lifecycle/orcad-managed-runtime'
import { MANAGED_SERVER_RUNTIME_CAPABILITY } from '../../shared/remote-runtime/protocol/host-runtime-capabilities'
import type { RuntimeStatus } from '../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { getRequiredStringFlag } from '../arguments/flags'
import { resolveInvokedCliCommand } from '../orchestration/recovery/runtime-compatibility'
import { printResult } from '../output/command-result-output'
import { isReplyLost } from '../runtime/connection/client-error-recovery'
import { RuntimeClientError } from '../runtime/connection/types'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { formatManagedServerStatus } from './managed-server-format'
import { reportAfterClosedConnection } from './managed-server-reconnect'
import { updatePairedServer } from './paired-server-update'
import { environmentFlag } from './remote-server-selection'

const UNSUPPORTED_MESSAGE =
  'This Orca runtime cannot manage servers over SSH. Run this on the computer whose Orca desktop app deployed the server, after updating Orca there.'

// Windows promotion and readiness waits can take ten minutes; allow headroom on slow hosts.
export const MANAGED_SERVER_ACTION_TIMEOUT_MS = 20 * 60_000
const READ_ONLY_METHODS = new Set(['managedServer.status'])

function unsupported(): RuntimeClientError {
  return new RuntimeClientError('incompatible_runtime', UNSUPPORTED_MESSAGE)
}

async function callManagedServer<TResult>(
  { client }: HandlerContext,
  method: string,
  params: { selector: string } & Record<string, unknown>
): Promise<RuntimeRpcSuccess<TResult>> {
  const status = await client.call<RuntimeStatus>('status.get')
  if (!status.result.capabilities?.includes(MANAGED_SERVER_RUNTIME_CAPABILITY)) {
    throw unsupported()
  }
  const readOnly = READ_ONLY_METHODS.has(method)
  try {
    return await client.call<TResult>(
      method,
      params,
      readOnly ? undefined : { timeoutMs: MANAGED_SERVER_ACTION_TIMEOUT_MS }
    )
  } catch (error) {
    if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
      throw unsupported()
    }
    // The runtime continues the action after this client times out.
    if (!readOnly && isReplyLost(error)) {
      throw new RuntimeClientError(
        'managed_server_in_progress',
        `Stopped waiting, but the desktop may still be running this action. Check \`${resolveInvokedCliCommand()} environment status ${environmentFlag(params.selector)}\` before retrying.`
      )
    }
    throw error
  }
}

/** Null once the restart's outcome was reported from status instead. */
async function callExpectingRestart<TResult>(
  context: HandlerContext,
  method: string,
  params: { selector: string } & Record<string, unknown>
): Promise<RuntimeRpcSuccess<TResult> | null> {
  try {
    return await callManagedServer<TResult>(context, method, params)
  } catch (error) {
    if (!(error instanceof RuntimeClientError) || error.code !== 'runtime_unavailable') {
      throw error
    }
    await reportAfterClosedConnection(context, { selector: params.selector })
    return null
  }
}

function selectorOf(context: HandlerContext): { selector: string } {
  return { selector: getRequiredStringFlag(context.flags, 'environment') }
}

type Outcome = { outcome: string; code?: string; reason?: string }

/** Reject unknown outcomes so newer-server responses cannot silently print undefined. */
function report<TResult extends Outcome, TSettled extends TResult['outcome']>(
  response: RuntimeRpcSuccess<TResult>,
  json: boolean,
  settled: readonly TSettled[],
  done: (result: Extract<TResult, { outcome: TSettled }>) => string,
  nextStep?: (result: TResult) => string | null
): void {
  const result = response.result
  if (!isSettled(result, settled)) {
    const reason = result.reason ?? `The managed Orca server action was ${result.outcome}.`
    const step = nextStep?.(result)
    throw new RuntimeClientError(
      `managed_server_${result.outcome}`,
      step ? `${reason} ${step}` : reason,
      result
    )
  }
  printResult({ ...response, result }, json, done)
}

function isSettled<TResult extends Outcome, TSettled extends TResult['outcome']>(
  result: TResult,
  settled: readonly TSettled[]
): result is Extract<TResult, { outcome: TSettled }> {
  return settled.some((outcome) => outcome === result.outcome)
}

export const MANAGED_SERVER_HANDLERS: Record<string, CommandHandler> = {
  'environment status': async (context) => {
    const response = await callManagedServer<OrcadManagedRuntimeStatus>(
      context,
      'managedServer.status',
      selectorOf(context)
    )
    printResult(response, context.json, formatManagedServerStatus)
  },
  'environment update': async (context) => {
    if (await updatePairedServer(context)) {
      return
    }
    const force = context.flags.get('force') === true
    // Like the desktop's confirm: force alone never ends terminals orcad runs itself when they cannot be counted.
    const endInProcessTerminals = force && context.flags.get('yes') === true
    const params = {
      ...selectorOf(context),
      force,
      ...(endInProcessTerminals ? { endInProcessTerminals } : {})
    }
    const response = await callExpectingRestart<OrcadManagedDeployResult>(
      context,
      'managedServer.update',
      params
    )
    if (!response) {
      return
    }
    report(
      response,
      context.json,
      ['created', 'updated', 'already-current'],
      (result) =>
        result.outcome === 'already-current'
          ? `Already on ${result.activeVersion}.`
          : `Updated ${result.environment.name} to ${result.activeVersion}.`,
      (result) => {
        if (endInProcessTerminals || result.outcome !== 'deferred') {
          return null
        }
        if (result.code === ORCAD_UPDATE_LEGACY_CHATS_CODE) {
          return 'On the desktop managing this host, open Settings → Updates → Servers and choose Update anyway.'
        }
        if (isOrcadUpdateChatsDeferral(result.code)) {
          return 'To update anyway, re-run with --force --yes: any running chats end their current turns.'
        }
        return result.forceable === true && isOrcadUncountedTerminalsDeferral(result.code)
          ? 'To update anyway, re-run with --force --yes: it goes ahead only if no terminal daemon is running, and terminals the server runs itself end.'
          : null
      }
    )
  },
  'environment rollback': async (context) => {
    const response = await callExpectingRestart<OrcadManagedRollbackResult>(
      context,
      'managedServer.rollback',
      selectorOf(context)
    )
    if (!response) {
      return
    }
    report(
      response,
      context.json,
      ['rolled-back'],
      (result) => `Rolled ${result.environment.name} back to ${result.activeVersion}.`
    )
  },
  'environment recover': async (context) => {
    const params = selectorOf(context)
    const acceptChangedState = context.flags.get('accept-changed-state') === true
    if (acceptChangedState && context.flags.get('yes') !== true) {
      throw new RuntimeClientError(
        'confirmation_required',
        `Restoring ${params.selector}'s prelaunch snapshot discards what the rejected build changed. Re-run with --yes to confirm.`
      )
    }
    const response = await callManagedServer<OrcadManagedRecoveryResult>(
      context,
      'managedServer.recover',
      acceptChangedState ? { ...params, acceptChangedState } : params
    )
    report(
      response,
      context.json,
      ['recovered', 'none'],
      (result) =>
        result.outcome === 'recovered'
          ? `Recovered ${result.environment.name} (${result.resolution}); active version ${result.activeVersion ?? 'none'}.`
          : 'Nothing to recover.',
      (result) =>
        !acceptChangedState && 'code' in result && result.code === ORCAD_RECOVERY_CHANGED_STATE_CODE
          ? 'To restore it from the CLI, re-run with --accept-changed-state --yes.'
          : null
    )
  },
  'environment stop': async (context) => {
    const params = selectorOf(context)
    if (context.flags.get('yes') !== true) {
      throw new RuntimeClientError(
        'confirmation_required',
        `Stopping ${params.selector} ends its terminals and unlinks it from this machine. Re-run with --yes to confirm.`
      )
    }
    const response = await callManagedServer<OrcadManagedStopResult>(
      context,
      'managedServer.stop',
      params
    )
    report(
      response,
      context.json,
      ['unlinked'],
      () =>
        `Stopped ${params.selector}, unlinked it from this machine and disconnected its SSH host.`
    )
  },
  'environment forget': async (context) => {
    const params = selectorOf(context)
    if (context.flags.get('yes') !== true) {
      throw new RuntimeClientError(
        'confirmation_required',
        `Forgetting ${params.selector} unlinks it from this machine without stopping it on its host. Re-run with --yes to confirm.`
      )
    }
    const response = await callManagedServer<OrcadManagedForgetResult>(
      context,
      'managedServer.forget',
      params
    )
    report(response, context.json, ['forgotten'], (result) =>
      result.sshTargetId
        ? `Unlinked ${params.selector} from this machine and disconnected its SSH host. The host was not contacted, so orcad may still be running there; connect the host to set its server up again.`
        : `Removed the WSL host ${params.selector} from this machine. Its distro was not contacted, so orcad may still be running there; add the distro again to set its server up again.`
    )
  },
  'environment cancel-stop': async (context) => {
    const params = selectorOf(context)
    const response = await callManagedServer<OrcadManagedCancelStopResult>(
      context,
      'managedServer.cancelStop',
      params
    )
    report(response, context.json, ['canceled', 'already-stopped', 'none'], (result) => {
      switch (result.outcome) {
        case 'canceled':
          return `Stop withdrawn; the server keeps serving ${result.activeVersion}.`
        case 'already-stopped':
          return `orcad had already exited. Run \`${resolveInvokedCliCommand()} environment stop ${environmentFlag(params.selector)} --yes\` to unlink it.`
        case 'none':
          return 'No stop is pending.'
      }
    })
  }
}
