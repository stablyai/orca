import type { CommandHandler } from '../../dispatch/dispatch'
import { refuseAgentServerRoute } from '../identity/agent-server-route'
import { printResult } from '../../output/command-result-output'
import { withReceiptNext } from '../receipt-next-text'
import { printOrchestrationResult } from '../agent-view'
import { checkView } from './message-agent-views'
import { getPresentNonBlankStringFlag } from '../../arguments/flags'
import { readCallerPaneKey } from '../../../shared/agent-hook-listener/transport/agent-hook-scrub-safe-env'
import { RuntimeClientError } from '../../runtime/connection/types'
import type {
  RuntimeRequestSelection,
  RuntimeRpcSuccess
} from '../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import {
  formatOrchestrationCheckText,
  prepareOrchestrationCheckOutput,
  type LegacyCompatibilityResult,
  type OrchestrationMessageSummary as MessageSummary
} from '../../../shared/orchestration/mailbox/orchestration-check-output'
import { ORCHESTRATION_CHECK_DISPATCH_RUNTIME_CAPABILITY } from '../../../shared/orchestration/orchestration-runtime-capabilities'
import { startCheckKeepalive } from './check-keepalive'
import { callOrchestrationMutation } from '../recovery/mutation-request'
import { getOptionalPositiveIntegerValueFlag } from '../numeric-flags'
import { readInjectedAgentSessionId } from '../../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import {
  flushOrchestrationStdout,
  resolveCompatibilityCliCommand
} from '../recovery/runtime-compatibility'
import {
  orchestrationCallerLabel,
  resolveOrchestrationTerminalHandle
} from '../identity/terminal-identity'
import { resolveRecipientReference } from '../../tab-reference/copied-tab-reference'

type CheckResult = {
  messages: MessageSummary[]
  count: number
  formatted?: string
  deliveryId?: string | null
  runId?: string
  timedOut?: boolean
  cancelled?: boolean
  connectionLost?: boolean
  legacyCompatibility?: LegacyCompatibilityResult
  next?: string
}

export const ORCHESTRATION_CHECK_HANDLER: Record<string, CommandHandler> = {
  'orchestration check': async (ctx) => {
    const { flags, client, cwd, json } = ctx
    const wait = flags.has('wait')
    const peek = flags.has('peek')
    // Older runtimes ignore peek, making --unread --peek destructive.
    if ([flags.has('unread'), peek, flags.has('all')].filter(Boolean).length > 1) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Choose at most one message read mode: --unread, --peek, or --all.'
      )
    }
    const timeoutMs = getOptionalPositiveIntegerValueFlag(flags, 'timeout-ms')
    const types = getPresentNonBlankStringFlag(flags, 'types')
    const run = getPresentNonBlankStringFlag(flags, 'run')
    const dispatch = getPresentNonBlankStringFlag(flags, 'dispatch')
    if (run && dispatch) {
      throw new RuntimeClientError('invalid_argument', 'Choose either --dispatch or --run.')
    }
    const ack = getPresentNonBlankStringFlag(flags, 'ack')
    await refuseAgentServerRoute('check', ctx)
    const terminalFlag = getPresentNonBlankStringFlag(flags, 'terminal')
    const terminalFlags = new Map(flags)
    if (terminalFlag && terminalFlag !== readInjectedAgentSessionId()) {
      terminalFlags.set(
        'terminal',
        await resolveRecipientReference(client, terminalFlag, { flag: '--terminal' })
      )
    }
    const terminal = await resolveOrchestrationTerminalHandle(
      terminalFlags,
      cwd,
      client,
      'terminal'
    )
    // Sessions use their injected id; inherited pane keys belong to a different caller.
    const paneKey =
      flags.has('terminal') || terminal === undefined ? undefined : readCallerPaneKey(process.env)
    const callerLabel = orchestrationCallerLabel(terminal)
    const stopKeepalive = wait ? startCheckKeepalive(timeoutMs) : null
    let result: Awaited<ReturnType<typeof client.call<CheckResult>>>
    try {
      const params = {
        terminal,
        terminalPaneKey: paneKey || undefined,
        // unread:false makes hosts that ignore peek fall back to non-consuming all mode.
        unread: flags.has('unread') ? true : peek ? false : undefined,
        peek: peek ? true : undefined,
        all: flags.has('all') ? true : undefined,
        types,
        format: flags.has('format') ? true : undefined,
        inject: flags.has('inject') ? true : undefined,
        compatibilityCliCommand: resolveCompatibilityCliCommand(),
        run,
        dispatch,
        ack,
        wait: wait ? true : undefined,
        timeoutMs
      }
      result = await callOrchestrationMutation<CheckResult>(
        client,
        flags,
        'orchestration.check',
        params,
        dispatch ? { requestSelection: namedDispatchSelection(params) } : undefined
      )
    } finally {
      stopKeepalive?.()
    }
    if (peek) {
      result = filterLegacyPeekResult(result, wait)
    }
    result = {
      ...result,
      result: prepareOrchestrationCheckOutput(result.result, callerLabel, flags.has('format'))
    }
    if (flags.has('full')) {
      printResult(result, json, (value) =>
        withReceiptNext(formatOrchestrationCheckText(value, callerLabel), value)
      )
    } else {
      printOrchestrationResult(result, json, checkView(callerLabel))
    }
    const compatibilityAck = result.result.legacyCompatibility?.ackMessageIds
    if (compatibilityAck && compatibilityAck.length > 0) {
      await flushOrchestrationStdout()
      await client.call('orchestration.check', {
        terminal,
        compatibilityAck: JSON.stringify({
          messageIds: compatibilityAck,
          types: types
            ?.split(',')
            .map((type) => type.trim())
            .filter(Boolean)
        })
      })
    }
  }
}

/** Checked on the connection that sends the read, so a runtime replaced in between cannot take it. */
function namedDispatchSelection(params: unknown): RuntimeRequestSelection {
  return {
    separateSocketRefusal:
      "A named Dispatch cannot be read through a paired machine's WSL host. Run check inside that WSL host, or check without --dispatch. No messages were read.",
    paramsForStatus: (status) => {
      const capabilities =
        typeof status === 'object' &&
        status !== null &&
        'capabilities' in status &&
        Array.isArray(status.capabilities)
          ? status.capabilities
          : []
      if (!capabilities.includes(ORCHESTRATION_CHECK_DISPATCH_RUNTIME_CAPABILITY)) {
        throw new RuntimeClientError(
          'invalid_argument',
          'The connected Orca runtime cannot read a named Dispatch. Update Orca there, or check without --dispatch. No messages were read.'
        )
      }
      return params
    }
  }
}

function filterLegacyPeekResult(
  result: RuntimeRpcSuccess<CheckResult>,
  wait: boolean
): RuntimeRpcSuccess<CheckResult> {
  const rawRowCount = result.result.messages.length
  const unreadOnly = result.result.messages.filter((message) => message.read !== 1)
  const removedReadRows = unreadOnly.length !== rawRowCount
  // Read rows reveal an older runtime returning before the requested unread wait is satisfied.
  if (wait && removedReadRows && unreadOnly.length === 0) {
    throw new RuntimeClientError(
      'peek_wait_unsupported',
      'The connected runtime does not support --peek with --wait; upgrade the runtime or use --wait without --peek.'
    )
  }
  if (removedReadRows && rawRowCount >= 100) {
    console.error(
      'Warning: this runtime returned only its newest 100 messages for --peek; older unread messages may be missing. Upgrade the runtime for exact peek results.'
    )
  }
  return {
    ...result,
    result: {
      ...result.result,
      // Filtered rows invalidate the older host's preformatted output.
      ...(removedReadRows ? { formatted: undefined } : {}),
      messages: unreadOnly,
      count: unreadOnly.length
    }
  }
}
