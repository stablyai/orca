import { formatAgentFieldsText } from '../agent-view'
import { withReceiptNext } from '../receipt-next-text'
import type { SendInterruptStatus } from '#shared/rpc-contract/orchestration/orchestration-params'
import { escapeTerminalControlCharacters } from '#shared/terminal/output/terminal-control-character-escape'
import {
  ORCHESTRATION_BEST_EFFORT_SEND_INTERRUPT_RUNTIME_CAPABILITY,
  ORCHESTRATION_REPLY_DEADLINE_RUNTIME_CAPABILITY,
  ORCHESTRATION_SEND_DELIVERY_MODE_RUNTIME_CAPABILITY
} from '#shared/orchestration/orchestration-runtime-capabilities'
import { getOptionalStringFlag, getPresentStringFlag } from '../../arguments/flags'
import type { RuntimeClient } from '../../runtime/client'
import { RuntimeClientError, type RuntimeCallOptions } from '../../runtime/connection/types'

type SendDeliveryMode = 'queue' | 'immediate'

const DURATION_UNITS = new Map([
  ['s', 1000],
  ['m', 60_000],
  ['h', 3_600_000],
  ['d', 86_400_000]
])

function duration(value: string, flag: string): number {
  const match = /^([1-9][0-9]*)([smhd])$/.exec(value)
  const ms = match && Number(match[1]) * (DURATION_UNITS.get(match[2]) ?? 0)
  if (!ms || !Number.isSafeInteger(ms)) {
    throw new RuntimeClientError(
      'invalid_argument',
      `--${flag} needs a duration such as 45s, 10m, 2h or 1d.`
    )
  }
  return ms
}

export function replyDeadline(flags: Map<string, string | boolean>): {
  deadlineMs?: number
  remindAfterMs?: number
} {
  const deadline = getPresentStringFlag(flags, 'deadline')
  const reminder = getPresentStringFlag(flags, 'remind-after')
  if (!deadline) {
    if (reminder) {
      throw new RuntimeClientError('invalid_argument', '--remind-after requires --deadline.')
    }
    return {}
  }
  const deadlineMs = duration(deadline, 'deadline')
  return reminder
    ? { deadlineMs, remindAfterMs: duration(reminder, 'remind-after') }
    : { deadlineMs }
}

function assertImmediateDeliveryCapability(capabilities: readonly unknown[]): void {
  if (!capabilities.includes(ORCHESTRATION_SEND_DELIVERY_MODE_RUNTIME_CAPABILITY)) {
    throw new RuntimeClientError(
      'unsupported_capability',
      "This Orca doesn't support orchestration send --delivery immediate yet."
    )
  }
}

function assertDeadlineCapability(capabilities: readonly unknown[]): void {
  if (!capabilities.includes(ORCHESTRATION_REPLY_DEADLINE_RUNTIME_CAPABILITY)) {
    throw new RuntimeClientError(
      'unsupported_capability',
      'This Orca cannot track reply deadlines. Nothing was sent.'
    )
  }
}

export async function resolveSendDeliveryOptions(
  flags: Map<string, string | boolean>,
  client: RuntimeClient
): Promise<{
  interrupt: true | undefined
  delivery: SendDeliveryMode | undefined
  runtimeId: string | undefined
}> {
  const interrupt = flags.get('interrupt') === true ? true : undefined
  const delivery = getOptionalStringFlag(flags, 'delivery')
  if (delivery !== undefined && delivery !== 'queue' && delivery !== 'immediate') {
    throw new RuntimeClientError(
      'invalid_argument',
      `Invalid --delivery value "${delivery}". Expected "queue" or "immediate".`
    )
  }
  if (interrupt && delivery === 'immediate') {
    throw new RuntimeClientError(
      'invalid_argument',
      '--delivery immediate cannot be combined with --interrupt.'
    )
  }
  const deadline = flags.has('deadline')
  if (!interrupt && delivery !== 'immediate' && !deadline) {
    return { interrupt: undefined, delivery, runtimeId: undefined }
  }
  const contract = await client.ensureOrchestrationContractCompatible()
  if (deadline) {
    assertDeadlineCapability(contract.capabilities)
  }
  if (delivery === 'immediate') {
    assertImmediateDeliveryCapability(contract.capabilities)
  }
  return { interrupt, delivery, runtimeId: contract.runtimeId }
}

export function buildSendCallOptions(
  dispatchCapability: string | undefined,
  interrupt: true | undefined,
  delivery: SendDeliveryMode | undefined,
  interruptRuntimeId: string | undefined,
  sendParams: Record<string, unknown>
): RuntimeCallOptions | undefined {
  const immediate = delivery === 'immediate'
  const deadline = sendParams.deadlineMs !== undefined
  if (!dispatchCapability && !interrupt && !immediate && !deadline) {
    return undefined
  }
  return {
    ...(dispatchCapability ? { orchestrationCapability: dispatchCapability } : {}),
    ...(interrupt || immediate || deadline
      ? {
          ...(interruptRuntimeId ? { preflightRuntimeId: interruptRuntimeId } : {}),
          requestSelection: {
            paramsForStatus: (status: unknown) => {
              const caps =
                typeof status === 'object' &&
                status !== null &&
                'capabilities' in status &&
                Array.isArray(status.capabilities)
                  ? status.capabilities
                  : []
              if (deadline) {
                assertDeadlineCapability(caps)
              }
              if (immediate) {
                assertImmediateDeliveryCapability(caps)
              }
              if (
                deadline ||
                immediate ||
                caps.includes(ORCHESTRATION_BEST_EFFORT_SEND_INTERRUPT_RUNTIME_CAPABILITY)
              ) {
                return sendParams
              }
              const { interrupt: _interrupt, ...plainSend } = sendParams
              return plainSend
            }
          }
        }
      : {})
  }
}

export function formatSendAgentReceipt({
  interrupt,
  next,
  ...fields
}: Record<string, unknown> & { interrupt?: SendInterruptStatus; next?: string }): string {
  const summary = formatAgentFieldsText(fields)
  return withReceiptNext(
    interrupt
      ? `${summary}\ninterrupt: ${escapeTerminalControlCharacters(interrupt, true)}`
      : summary,
    { next }
  )
}
