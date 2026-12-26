// Who an ask card to an agent on a paired computer names, and where it says that agent is.
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type {
  BotRequestCard,
  BotRequestCardReading
} from '../../../../shared/bots/requests/bot-request-card'
import type { PairedServerHostRead } from '@/components/bots/hosts/paired-server-host-match'
import { hostWithInstallation } from '@/components/bots/hosts/paired-server-host-match'

export type ClientAskCardTarget = {
  /** The agent host of this app the ask went to, when it is one of its own. */
  hostId: ExecutionHostId | null
  name: string
  /** True when the agent is on the computer the asking chat runs on, whichever window shows it. */
  sameComputer: boolean
}

/** The agent's name from this app's catalog of that computer, else its answer's sender, else what
 *  the card stored, which cards written before names were resolved hold as the `--to` address. */
export function clientAskCardTarget(args: {
  card: Pick<BotRequestCard, 'toBotId' | 'toBotName'>
  client: NonNullable<BotRequestCard['client']>
  reading: Pick<BotRequestCardReading, 'botName'>
  reads: ReadonlyMap<ExecutionHostId, PairedServerHostRead>
  chatHostId: ExecutionHostId | null
  bots: readonly { id: string; name: string; hostId: ExecutionHostId }[]
}): ClientAskCardTarget {
  const hostId = hostWithInstallation(args.reads, args.client.installationId)
  const catalogName =
    hostId === null
      ? undefined
      : args.bots.find((bot) => bot.hostId === hostId && bot.id === args.card.toBotId)?.name
  const chatInstallation = args.chatHostId ? args.reads.get(args.chatHostId)?.installationId : null
  return {
    hostId,
    name: catalogName ?? args.reading.botName ?? args.card.toBotName,
    sameComputer: chatInstallation === args.client.installationId
  }
}
