import type { RpcSendParams } from '#shared/rpc-contract/rpc-send-params'
import type { CommandHandler } from '../../dispatch/dispatch'
import { refuseAgentServerRoute } from '../identity/agent-server-route'
import { printResult } from '../../output/command-result-output'
import { withReceiptNext } from '../receipt-next-text'
import { printOrchestrationResult } from '../agent-view'
import { checkView } from './message-agent-views'
import { getPresentNonBlankStringFlag } from '../../arguments/flags'
import { readCallerPaneKey } from '#shared/agent-hook-listener/transport/agent-hook-scrub-safe-env'
import { RuntimeClientError } from '../../runtime/connection/types'
import type {
  RuntimeRequestSelection,
  RuntimeRpcSuccess
} from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import {
  formatOrchestrationCheckText,
  prepareOrchestrationCheckOutput,
  type OrchestrationCheckResult
} from '#shared/orchestration/mailbox/orchestration-check-output'
import { ORCHESTRATION_CHECK_DISPATCH_RUNTIME_CAPABILITY } from '#shared/orchestration/orchestration-runtime-capabilities'
import { startCheckKeepalive } from './check-keepalive'
import { callOrchestrationMutation } from '../recovery/mutation-request'
import { getOptionalPositiveIntegerValueFlag } from '../numeric-flags'
import {
  flushOrchestrationStdout,
  resolveCompatibilityCliCommand
} from '../recovery/runtime-compatibility'
import {
  orchestrationCallerLabel,
  resolveOrchestrationTerminalHandle
} from '../identity/terminal-identity'

export const ORCHESTRATION_CHECK_HANDLER: Record<string, CommandHandler> = {
  'orchestration check': async (ctx) => {
    const { flags, client, json } = ctx
    const follow = flags.has('follow')
    const wait = flags.has('wait') || follow
    const peek = flags.has('peek')
    // Older runtimes ignore peek, making --unread --peek destructive.
    if ([flags.has('unread'), peek, flags.has('all')].filter(Boolean).length > 1) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Choose at most one message read mode: --unread, --peek, or --all.'
      )
    }
    if (follow && (peek || flags.has('all') || flags.has('retry-request'))) {
      throw new RuntimeClientError(
        'invalid_argument',
        flags.has('retry-request')
          ? '--retry-request cannot be used with --follow.'
          : '--follow only works with consuming reads; omit --peek and --all.'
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
    const terminal = await resolveOrchestrationTerminalHandle(flags, client, 'terminal')
    // Sessions use their injected id; inherited pane keys belong to a different caller.
    const paneKey =
      flags.has('terminal') || terminal === undefined ? undefined : readCallerPaneKey(process.env)
    const callerLabel = orchestrationCallerLabel(terminal)
    const stopKeepalive = wait ? startCheckKeepalive(timeoutMs) : null
    let result: RuntimeRpcSuccess<OrchestrationCheckResult>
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
      if (follow) {
        await runCheckFollow(ctx, callerLabel, params)
        return
      }
      result = await callOrchestrationMutation(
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
  result: RuntimeRpcSuccess<OrchestrationCheckResult>,
  wait: boolean
): RuntimeRpcSuccess<OrchestrationCheckResult> {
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

async function runCheckFollow(
  ctx: Parameters<CommandHandler>[0],
  callerLabel: string,
  params: RpcSendParams<'orchestration.check'>
): Promise<void> {
  const { client, flags, json } = ctx
  const loopAbort = new AbortController()
  type FollowEnd = { kind: 'cancelled' | 'dead_reader' | 'closed' | 'error'; error?: Error }
  const state: { stop: 'user' | 'stdout' | null; end: FollowEnd | null } = { stop: null, end: null }
  let sub: { close: () => void; mailbox: string } | null = null
  const halt = (kind: 'user' | 'stdout'): void => {
    state.stop ??= kind
    loopAbort.abort()
    sub?.close()
  }
  const onStop = (): void => halt('user')
  const onStdoutErr = (): void => halt('stdout')
  const emitAndFlush = async (
    wrapped: RuntimeRpcSuccess<OrchestrationCheckResult>,
    errMsg: string
  ): Promise<boolean> => {
    if (flags.has('full')) {
      const text = withReceiptNext(
        formatOrchestrationCheckText(wrapped.result, callerLabel),
        wrapped.result
      )
      console.log(json ? JSON.stringify(wrapped) : text)
    } else {
      printOrchestrationResult(wrapped, json, checkView(callerLabel))
    }
    await flushOrchestrationStdout().catch(onStdoutErr)
    if (state.stop === 'stdout') {
      console.error(`error: runtime_unavailable: ${errMsg}`)
      process.exitCode = 1
      return false
    }
    return true
  }
  process.on('SIGINT', onStop)
  process.on('SIGTERM', onStop)
  process.stdout.on('error', onStdoutErr)
  try {
    const { terminal, terminalPaneKey, types, run, dispatch, timeoutMs } = params
    sub = await client.openCheckFollow(
      { terminal, terminalPaneKey, types, run, dispatch },
      (end) => {
        state.end ??= end
        if (end.kind === 'cancelled' || end.kind === 'dead_reader') {
          loopAbort.abort()
        }
      },
      { signal: loopAbort.signal }
    )
    const boundRun = run ?? (sub.mailbox.startsWith('run:') ? sub.mailbox.slice(4) : undefined)
    let idleDeadline = timeoutMs !== undefined ? Date.now() + timeoutMs : undefined
    for (let first = true; !state.stop && !state.end; first = false) {
      if (process.stdout.destroyed || !process.stdout.writable) {
        break
      }
      const checkParams = {
        ...params,
        run: boundRun,
        ack: first ? params.ack : undefined,
        wait: true,
        timeoutMs: idleDeadline !== undefined ? Math.max(1, idleDeadline - Date.now()) : 45_000
      }
      let result: RuntimeRpcSuccess<OrchestrationCheckResult>
      try {
        const opts = {
          ...(dispatch ? { requestSelection: namedDispatchSelection(checkParams) } : {}),
          signal: loopAbort.signal
        }
        result = await callOrchestrationMutation(
          client,
          flags,
          'orchestration.check',
          checkParams,
          opts
        )
      } catch (error) {
        const d = error instanceof RuntimeClientError ? error.data : null
        const hasRecovery = typeof d === 'object' && d !== null && 'recovery' in d
        if (!hasRecovery && (state.stop || state.end)) {
          break
        }
        throw error
      }
      const prepared = prepareOrchestrationCheckOutput(
        result.result,
        callerLabel,
        flags.has('format')
      )
      const wrapped: RuntimeRpcSuccess<OrchestrationCheckResult> = { ...result, result: prepared }
      if (prepared.messages.length > 0) {
        idleDeadline = timeoutMs !== undefined ? Date.now() + timeoutMs : undefined
        const ids = prepared.messages.map((m) => m.id).join(', ')
        if (!(await emitAndFlush(wrapped, `Output closed before delivering: ${ids}`))) {
          break
        }
        const messageIds = prepared.legacyCompatibility?.ackMessageIds
        if (messageIds?.length) {
          await client.call('orchestration.check', {
            terminal,
            compatibilityAck: JSON.stringify({
              messageIds,
              types: types
                ?.split(',')
                .map((t) => t.trim())
                .filter(Boolean)
            })
          })
        }
      } else if (
        prepared.cancelled ||
        prepared.connectionLost ||
        (timeoutMs !== undefined && (prepared.timedOut || Date.now() >= idleDeadline!))
      ) {
        await emitAndFlush(wrapped, 'Output closed before writing response.')
        break
      }
    }
    if (!state.stop && state.end) {
      const byKind = {
        dead_reader: ['runtime_timeout', 'Follow ended: unread mail was not consumed in time.'],
        cancelled: ['check_cancelled', 'Follow cancelled: mailbox consumer changed.'],
        closed: ['runtime_unavailable', 'Orca closed the follow connection.'],
        error: ['runtime_unavailable', 'Follow connection failed.']
      } as const
      const [code, msg] = byKind[state.end.kind]
      throw state.end.kind === 'error' && state.end.error
        ? state.end.error
        : new RuntimeClientError(code, msg)
    }
  } finally {
    sub?.close()
    process.off('SIGINT', onStop)
    process.off('SIGTERM', onStop)
    process.stdout.off('error', onStdoutErr)
  }
}
