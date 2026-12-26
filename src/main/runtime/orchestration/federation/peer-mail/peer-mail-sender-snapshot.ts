import { agentMessageSenderName } from '../../../../../shared/agent-session/journal/agent-session-message-source'
import { parseBotAvatar } from '../../../../../shared/bot-avatar'
import { parseOrcaSessionAddress } from '../../../../../shared/agent-session/identity/orca-session-address'
import { isTerminalHandle } from '../../../../../shared/terminal/terminal-handle-prefix'
import type { PeerMailSender } from '../../../../../shared/rpc-contract/orchestration/orchestration-peer-mail-params'

export type PeerMailSenderSnapshotInput = Omit<PeerMailSender, 'bot'> & {
  bot?: Omit<NonNullable<PeerMailSender['bot']>, 'id'> & { id?: string }
}

/** Strips bot and host identity before snapshotting teammate mail so it can never match an owner's bot. */
export function stripPeerMailSenderBotIdentity(
  sender: PeerMailSender | undefined
): PeerMailSenderSnapshotInput | undefined {
  if (!sender) {
    return undefined
  }
  const { hostId: _hostId, bot, ...rest } = sender
  return {
    ...rest,
    ...(bot ? { bot: { name: bot.name, avatar: bot.avatar } } : {})
  }
}

export type PeerMailSenderSnapshotOptions = {
  /** Receiving host's own installation id; required before persisting `botHostId`. */
  ownInstallationId?: string | null
  /** Verified installation id of the authenticated paired server (overrides wire `hostId`). */
  verifiedHostId?: string | null
  /** True for teammate or shared-host mail: strips bot/host identity and marks `teammate: true`. */
  teammate?: boolean
}

const MAX_STRUCTURED_ID_LENGTH = 200

function boundedId(value: string | null | undefined): string | undefined {
  const trimmed = value?.trim()
  return trimmed && trimmed.length <= MAX_STRUCTURED_ID_LENGTH ? trimmed : undefined
}

/** The card's sender for mail from a paired Orca, kept on the message: its label is the party, named by
 *  what that Orca sent. The sender's fields grant nothing: a click opens only on the Orca this one
 *  verified the mail came from, through a host this window already has. */
export function peerMailSenderSnapshot(
  label: string,
  sender: PeerMailSenderSnapshotInput | undefined,
  options?: PeerMailSenderSnapshotOptions
): string | undefined {
  if (!sender) {
    return undefined
  }
  const host = agentMessageSenderName(sender.computer)
  const teammate = options?.teammate === true
  const ownId = boundedId(options?.ownInstallationId)
  const resolvedHostId = teammate
    ? undefined
    : (boundedId(options?.verifiedHostId) ?? boundedId(sender.hostId))
  // Fail closed when a peer claims this host's own installationId: drop both botHostId and botId.
  const selfClaimed = Boolean(ownId && resolvedHostId && resolvedHostId === ownId)
  const botId = !teammate && !selfClaimed && sender.bot ? boundedId(sender.bot.id) : undefined
  const botHostId =
    !teammate && !selfClaimed && sender.bot && ownId && resolvedHostId ? resolvedHostId : undefined
  const { address } = sender
  const verifiedHostId = boundedId(options?.verifiedHostId)
  // Only a verified id names where the link opens; the wire's own claim could name another Orca.
  const origin =
    !teammate && address && opensOnItsOrca(address)
      ? {
          address,
          ...(ownId && verifiedHostId && verifiedHostId !== ownId ? { verifiedHostId } : {})
        }
      : undefined
  return JSON.stringify({
    version: 1,
    sender: {
      party: { address: label, terminalHandle: null, orcaSessionId: null },
      name: agentMessageSenderName(sender.bot?.name ?? sender.name ?? label),
      ...(sender.agent ? { agent: sender.agent } : {}),
      ...(sender.bot ? { bot: true } : {}),
      ...(portableAvatar(sender.bot?.avatar) ? { botAvatar: sender.bot?.avatar } : {}),
      ...(botId ? { botId } : {}),
      ...(botHostId ? { botHostId } : {}),
      ...(teammate ? { teammate: true } : {}),
      ...(host ? { host } : {}),
      ...(origin ? { origin } : {})
    }
  })
}

function opensOnItsOrca(address: string): boolean {
  return parseOrcaSessionAddress(address) !== null || isTerminalHandle(address)
}

const EMOJI = /^\p{Extended_Pictographic}/u

/** A mascot or emoji draws anywhere; an upload lives on the bot's own computer, so its initial shows. */
function portableAvatar(avatar: string | null | undefined): boolean {
  const parsed = parseBotAvatar(avatar ?? null)
  return (
    parsed?.kind === 'mascot' ||
    (parsed?.kind === 'emoji' && EMOJI.test(parsed.emoji) && parsed.emoji.length <= 16)
  )
}
