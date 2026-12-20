import type { z } from 'zod'
import type { TerminalSend } from '../../../../../shared/rpc-contract/terminal/terminal-unary-params'
import { assertLegacyAiVaultResumeCommandAllowed } from '../../../../ai-vault/structured-sessions/structured-session-ownership'
import { isPersonRpcCaller } from '../../callers/rpc-caller-identity'
import type { RpcContext } from '../../core'
import { isTerminalSendGuardNotWritable } from './terminal-input-delivery'

export function isPairedPhone(context: RpcContext): boolean {
  return (
    context.clientKind === 'mobile' &&
    context.caller?.kind === 'paired-device' &&
    context.caller.deviceId === context.pairedDeviceId &&
    !!context.clientId &&
    isPersonRpcCaller(context)
  )
}

export async function sendTerminalChatFollowUp(
  params: z.infer<typeof TerminalSend>,
  context: RpcContext
) {
  const { runtime, signal } = context
  const refused = { send: { handle: params.terminal, accepted: false, bytesWritten: 0 } }
  if (
    !params.chatFollowUp ||
    !isPairedPhone(context) ||
    params.client?.type !== 'mobile' ||
    context.clientId !== params.client.id ||
    params.inputSequence ||
    params.inputKind ||
    params.text ||
    params.enter ||
    params.interrupt
  ) {
    return refused
  }
  const { message, ...target } = params.chatFollowUp
  await assertLegacyAiVaultResumeCommandAllowed(message, () =>
    runtime.ensureStructuredAgentSessionHost()
  )
  try {
    return { send: await runtime.sendMobileFollowUp(params.terminal, target, message, signal) }
  } catch (error) {
    if (isTerminalSendGuardNotWritable(error)) {
      return refused
    }
    throw error
  }
}
