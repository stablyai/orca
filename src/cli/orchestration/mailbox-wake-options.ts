import { getPresentStringFlag } from '../arguments/flags'
import { RuntimeClientError, type RuntimeCallOptions } from '../runtime/connection/types'
import { MAILBOX_WAKE_POLICY_CAPABILITY } from '../../shared/orchestration/orchestration-runtime-capabilities'
import {
  MAX_MAILBOX_WAKE_EVERY,
  MailboxWakePolicySchema,
  type MailboxWakePolicy
} from '../../shared/orchestration/mailbox/mailbox-wake-policy'

export function mailboxWakePolicyFromFlags(
  flags: Map<string, string | boolean>
): MailboxWakePolicy | undefined {
  const count = getPresentStringFlag(flags, 'wake-every')
  const deadline = getPresentStringFlag(flags, 'wake-deadline')
  if (count === undefined && deadline === undefined) {
    return undefined
  }
  if (
    count === undefined ||
    !/^[1-9][0-9]*$/.test(count) ||
    Number(count) < 2 ||
    Number(count) > MAX_MAILBOX_WAKE_EVERY
  ) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Pass --wake-every with a whole number from 2 to ${MAX_MAILBOX_WAKE_EVERY}.`
    )
  }
  const seconds = /^([1-9][0-9]*)s$/.exec(deadline ?? '60s')
  const parsed = MailboxWakePolicySchema.safeParse({
    wakeEvery: Number(count),
    wakeDeadlineMs: Number(seconds?.[1]) * 1_000
  })
  if (!parsed.success) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Pass --wake-deadline as a positive whole number of seconds within the timer limit, e.g. 60s.'
    )
  }
  return parsed.data
}

// Older hosts discard unknown fields. Check the actual recipient on the mutation connection.
export function mailboxWakeCallOptions(params: unknown): RuntimeCallOptions {
  return {
    requestSelection: {
      paramsForStatus(status: unknown) {
        if (
          typeof status !== 'object' ||
          status === null ||
          !('capabilities' in status) ||
          !Array.isArray(status.capabilities) ||
          !status.capabilities.includes(MAILBOX_WAKE_POLICY_CAPABILITY)
        ) {
          throw new RuntimeClientError(
            'unsupported_capability',
            'This Orca server does not support mailbox wake batching. Nothing was sent.',
            { requestSent: false, effectsApplied: false }
          )
        }
        return params
      }
    }
  }
}
