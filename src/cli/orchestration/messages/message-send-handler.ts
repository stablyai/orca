import type { CommandHandler } from '../../dispatch/dispatch'
import { printSendReceipt } from './message-send-receipt'
import {
  getOptionalStringFlag,
  getOptionalStringFlagAllowingEmpty,
  getPresentNonBlankRepeatedStringFlag,
  getPresentNonBlankStringFlag,
  getPresentStringFlag,
  getRequiredStringFlag
} from '../../arguments/flags'
import {
  BOT_HANDOFF_LAUNCH_RELAY_REFUSAL,
  botHandoffLaunchRouteError
} from '#shared/orchestration/bot-handoff-launch-options'
import { ORCHESTRATION_BOT_HANDOFF_LAUNCH_OPTIONS_RUNTIME_CAPABILITY } from '#shared/orchestration/orchestration-runtime-capabilities'
import { RuntimeClientError } from '../../runtime/connection/types'
import { readTextOrFileFlag } from '../../arguments/command-body-input'
import { readInjectedAgentSessionId } from '../../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { readCallerPaneKey } from '../../../shared/agent-hook-listener/transport/agent-hook-scrub-safe-env'
import {
  INTERRUPT_UNAVAILABLE,
  SEND_FOR_QUESTION_EMPTY_ERROR,
  sendInterruptArgumentError,
  WORKER_DONE_BLANK_BODY_ERROR
} from '../../../shared/rpc-contract/orchestration/orchestration-params'
import { requireWorkerDoneSettlement } from '../workers/orchestration-worker-settlement'
import { getOptionalStructuredMessagePayload } from './message-payload'
import { callOrchestrationMutation } from '../recovery/mutation-request'
import { isDevCliInvocation } from '../recovery/runtime-compatibility'
import { refuseAgentServerRoute, requirePeerMailCarrier } from '../identity/agent-server-route'
import {
  resolveOrchestrationTerminalHandle,
  throwNoActiveSenderTerminal
} from '../identity/terminal-identity'
import { resolveCallerFilePath } from '../../arguments/caller-file-path'
import { resolveRecipientReference } from '../../tab-reference/copied-tab-reference'
import { isBackgroundWakeSender } from '../../../shared/orchestration/mailbox/background-wake-sender'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { OrchestrationUnsentResult } from '#shared/orchestration/mailbox/orchestration-send-result'
import { buildSendCallOptions, resolveSendDeliveryOptions } from './send-interrupt-options'

const WORKER_DONE_RETRY_MS = 120_000

function getLifecycleGroupRecipientError(type: 'worker_done' | 'heartbeat'): string {
  return `${type} messages belong to one exact Dispatch and cannot target a group address.`
}

function rejectLifecycleGroupRecipient(type: string | undefined, to: string): void {
  if ((type === 'worker_done' || type === 'heartbeat') && to.startsWith('@')) {
    throw new RuntimeClientError('invalid_argument', getLifecycleGroupRecipientError(type))
  }
}

export const ORCHESTRATION_SEND_HANDLER: Record<string, CommandHandler> = {
  'orchestration send': async (ctx) => {
    const { flags, client, cwd, json } = ctx
    // An empty --type/--to/--chat/--item/--run/--thread-id/--on/--on-client must fail, not fall back to the host default: status, the caller's own Run, the Home Chat, this Orca.
    const type = getPresentStringFlag(flags, 'type')
    const toFlag = getPresentStringFlag(flags, 'to')
    const chat = getPresentStringFlag(flags, 'chat')
    const item = getPresentStringFlag(flags, 'item')
    const run = getPresentStringFlag(flags, 'run')
    const threadId = getPresentStringFlag(flags, 'thread-id')
    const on = getPresentStringFlag(flags, 'on')
    const onClient = getPresentStringFlag(flags, 'on-client')
    const model = getPresentNonBlankStringFlag(flags, 'model')
    const effort = getPresentNonBlankStringFlag(flags, 'effort')
    const routeError = botHandoffLaunchRouteError({
      to: toFlag,
      type,
      chat,
      item,
      on,
      onClient,
      model,
      effort
    })
    if (routeError) {
      throw new RuntimeClientError('invalid_argument', routeError)
    }
    if (model !== undefined && client.isRemote) {
      throw new RuntimeClientError('capability_unsupported', BOT_HANDOFF_LAUNCH_RELAY_REFUSAL)
    }
    const files = attachedFiles(flags, cwd)
    const body = await readTextOrFileFlag(flags, cwd, 'body', false)
    // Older runtimes read '' as no body and complete the Task without its report.
    if (type === 'worker_done' && body?.trim() === '') {
      throw new RuntimeClientError('invalid_argument', WORKER_DONE_BLANK_BODY_ERROR)
    }
    const rawForQuestion = getOptionalStringFlagAllowingEmpty(flags, 'for')
    const forQuestion = rawForQuestion?.trim()
    if (rawForQuestion !== undefined && forQuestion === '') {
      throw new RuntimeClientError('invalid_argument', SEND_FOR_QUESTION_EMPTY_ERROR)
    }
    const outcome = getOptionalStringFlag(flags, 'outcome')
    if (type !== 'worker_done' && outcome !== undefined) {
      throw new RuntimeClientError(
        'invalid_argument',
        '--outcome is only valid with --type worker_done.'
      )
    }
    // Read before any runtime call so a blank or shell-mangled --payload fails without touching the host.
    const payload = getOptionalStructuredMessagePayload(flags)
    await refuseAgentServerRoute('send', ctx)
    await requirePeerMailCarrier(ctx)
    // With --on the recipient lives on that server, so this Orca's tabs cannot name it.
    const to = toFlag
      ? await resolveRecipientReference(client, toFlag, {
          remote: Boolean(on)
        })
      : toFlag
    if (to) {
      rejectLifecycleGroupRecipient(type, to)
    }
    if (
      (type === 'worker_done' || type === 'heartbeat') &&
      !getOptionalStringFlag(flags, 'from') &&
      !process.env.ORCA_TERMINAL_HANDLE &&
      !readInjectedAgentSessionId()
    ) {
      // Focus cannot establish lifecycle ownership; never guess a worker for an identity-less subprocess.
      throwNoActiveSenderTerminal()
    }

    const {
      interrupt,
      delivery,
      runtimeId: deliveryRuntimeId
    } = await resolveSendDeliveryOptions(flags, client)

    // Preserve the env handle across remints for older runtimes' lifecycle ownership checks.
    // A background job's wake keeps its sender name; the host still binds the session it runs as.
    const declared = getOptionalStringFlag(flags, 'from')
    const from = isBackgroundWakeSender(declared)
      ? declared
      : await resolveOrchestrationTerminalHandle(flags, client, 'from')
    const sendParams = {
      from,
      to,
      chat,
      item,
      ...(model === undefined ? {} : { model, effort }),
      ...(forQuestion !== undefined ? { forQuestion } : {}),
      ...files,
      run,
      on,
      onClient,
      subject: getRequiredStringFlag(flags, 'subject'),
      body,
      type,
      priority: getOptionalStringFlag(flags, 'priority'),
      threadId,
      payload,
      // Pane keys survive remints; sessions instead authenticate by injected id, never inherited pane keys.
      senderPaneKey:
        from === undefined || readInjectedAgentSessionId()
          ? undefined
          : readCallerPaneKey(process.env),
      waitForLifecycleSettlement: type === 'worker_done' ? true : undefined,
      ...(interrupt ? { interrupt: true } : {}),
      ...(delivery ? { delivery } : {}),
      devMode: isDevCliInvocation()
    }
    if (interrupt) {
      const error = sendInterruptArgumentError(sendParams)
      if (error) {
        throw new RuntimeClientError('invalid_argument', error)
      }
    }
    const dispatchCapability = getOptionalStringFlag(flags, 'dispatch-capability')
    const sendOptions = buildSendCallOptions(
      dispatchCapability,
      interrupt,
      delivery,
      deliveryRuntimeId,
      sendParams
    )
    const response = await callOrchestrationMutation<
      Exclude<RpcResultByMethod['orchestration.send'], OrchestrationUnsentResult>
    >(
      client,
      flags,
      'orchestration.send',
      sendParams,
      model === undefined
        ? sendOptions
        : {
            ...sendOptions,
            requestSelection: {
              paramsForStatus: (status) => {
                requireHandoffLaunchCapability(status)
                return sendOptions?.requestSelection
                  ? sendOptions.requestSelection.paramsForStatus(status)
                  : sendParams
              }
            }
          },
      // Workers report once before ending their turn; retry outages and timeouts so worker_done is not lost.
      // The 120 s budget bounds retry starts: a backoff must fit inside it, and a retry starts only if
      // it is still open after the backoff. Each attempt can then wait out the send's own inactivity
      // timeout (110 s, refreshed by keepalives) plus connection setup, so the whole send can run past
      // 120 s. After a timeout, a possibly delivered report gets exactly one replay, never a fresh send.
      type === 'worker_done' ? WORKER_DONE_RETRY_MS : 0
    )
    const result: typeof response =
      interrupt && !response.result.interrupt
        ? { ...response, result: { ...response.result, interrupt: INTERRUPT_UNAVAILABLE } }
        : response
    await requireWorkerDoneSettlement(client, type, sendParams.payload, result.result)
    if ('lifecycle' in result.result && result.result.lifecycle?.action === 'rejected') {
      throw new RuntimeClientError(result.result.lifecycle.code, result.result.lifecycle.reason)
    }
    printSendReceipt(result, json, flags.has('full'))
  }
}

// Check on the same connection that will carry the mutation.
function requireHandoffLaunchCapability(status: unknown): void {
  if (
    typeof status !== 'object' ||
    status === null ||
    !('capabilities' in status) ||
    !Array.isArray(status.capabilities) ||
    !status.capabilities.includes(ORCHESTRATION_BOT_HANDOFF_LAUNCH_OPTIONS_RUNTIME_CAPABILITY)
  ) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      'This Orca runtime does not support bot handoff launch options. Update or restart Orca and try again. Nothing was sent.',
      { requestSent: false, effectsApplied: false }
    )
  }
}

/** `--file`, each by its full path from the caller's folder. */
function attachedFiles(flags: Map<string, string | boolean>, cwd: string): { files?: string[] } {
  const files = getPresentNonBlankRepeatedStringFlag(flags, 'file').map((path) =>
    resolveCallerFilePath(path, cwd)
  )
  return files.length > 0 ? { files } : {}
}
