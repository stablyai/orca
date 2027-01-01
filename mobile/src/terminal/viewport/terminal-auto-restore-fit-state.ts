import { isMobileMethodUnavailableError } from '../../transport/rpc/mobile-method-unavailable'
import {
  terminalAutoRestoreFitRead,
  terminalAutoRestoreFitSave
} from '../host-operations/mobile-terminal-operations'

type TerminalAutoRestoreFitByHost = Record<string, number | null | undefined>

type TerminalAutoRestoreFitSender = Parameters<typeof terminalAutoRestoreFitRead.request>[0]

/** The computer's Orca predates choosing this from a phone. */
export class TerminalAutoRestoreFitUnsupportedError extends Error {}

export async function readTerminalAutoRestoreFitMs(
  client: TerminalAutoRestoreFitSender
): Promise<number | null> {
  const raw = await terminalAutoRestoreFitRead.request(client)
  const reply = terminalAutoRestoreFitRead.interpret(raw)
  // Null is a choice of its own (never), so no usable answer has to throw.
  if (!reply) {
    throw !raw.ok && isMobileMethodUnavailableError(raw.error.code, raw.error.message)
      ? new TerminalAutoRestoreFitUnsupportedError()
      : new Error('the computer did not say')
  }
  return reply.ms
}

export async function saveTerminalAutoRestoreFitMs(
  client: TerminalAutoRestoreFitSender,
  ms: number | null
): Promise<number | null> {
  const reply = terminalAutoRestoreFitSave.interpret(
    await terminalAutoRestoreFitSave.request(client, { ms })
  )
  if (reply) {
    return reply.ms
  }
  const current = await readTerminalAutoRestoreFitMs(client)
  if (current !== ms) {
    throw new Error('the computer refused the choice')
  }
  return current
}

export function setTerminalAutoRestoreFitMsForHost(
  current: TerminalAutoRestoreFitByHost,
  hostId: string,
  value: number | null | undefined
): TerminalAutoRestoreFitByHost {
  if (current[hostId] === value) {
    return current
  }
  return { ...current, [hostId]: value }
}
