import { useEffect, useState } from 'react'
import { createBot } from '@/lib/bot-catalog'
import type { Bot } from '../../../../shared/bot-types'
import type { BotProposal } from '../../../../shared/bots/bot-proposal'
import {
  LOCAL_EXECUTION_HOST_ID,
  UNRESOLVED_OWNER_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { BotCreateParams } from '../../../../shared/rpc-contract/bots-params'
import { useBotCreateHost, type BotCreateHost } from './bot-create-hosts'
import { openRemoteOfferBot, type BotOfferRoute } from './bot-offer-acceptance'

/** New bot opened from an offer card: the computers that can accept it, and the card's accept. */
export type BotOfferDialogAcceptance = {
  sourceHostId: ExecutionHostId
  initial: BotOfferRoute
  explicit: boolean
  routes: readonly BotOfferRoute[]
  busy: boolean
  submit: (route: BotOfferRoute | undefined, params: BotCreateParams) => Promise<Bot | null>
}

export function useBotOfferHostChoice(
  open: boolean,
  hosts: readonly ExecutionHostId[] | undefined,
  offerHostId: ExecutionHostId | undefined,
  offer: BotOfferDialogAcceptance | undefined,
  proposal: Pick<BotProposal, 'worktrees'> | undefined
) {
  const initial = offer?.initial
  const raw = useBotCreateHost(open, hosts, initial?.hostId ?? offerHostId, initial)
  // A pairing replaced while the dialog is open can't accept for the computer that was picked.
  const [pinned, setPinned] = useState(initial?.installationId)
  // A destination that connects after Edit opened is picked, unless the owner already picked one.
  const unresolved = raw.host.hostId === UNRESOLVED_OWNER_HOST_ID
  const resolved = initial?.hostId === UNRESOLVED_OWNER_HOST_ID ? undefined : initial
  const { setHostId } = raw
  useEffect(() => {
    if (unresolved && resolved) {
      setPinned(resolved.installationId)
      setHostId(resolved.hostId)
    }
  }, [unresolved, resolved, setHostId])
  const routeOf = (hostId: ExecutionHostId) =>
    offer?.routes.find((route) => route.hostId === hostId)
  const route = routeOf(raw.host.hostId)
  const here = raw.host.hostId === (offer?.sourceHostId ?? offerHostId ?? LOCAL_EXECUTION_HOST_ID)
  const worktrees = proposal?.worktrees
  const omitted = offer && !here ? worktrees : undefined
  const choice = {
    hostChoice: raw,
    here,
    omitted,
    worktrees: omitted ? undefined : worktrees,
    create: (hostId: ExecutionHostId, params: BotCreateParams): Promise<Bot | null> =>
      offer ? offer.submit(route, params) : createBot(hostId, params),
    reveal: (bot: Bot) =>
      offer && !here && route ? () => openRemoteOfferBot(route, bot) : undefined
  }
  if (!offer) {
    return choice
  }
  const legacyHere = here && !offer.explicit
  const selectable = (host: BotCreateHost): BotCreateHost => {
    if (host.blocked || (host.hostId === offer.sourceHostId && !offer.explicit)) {
      return host
    }
    const target = routeOf(host.hostId)
    return { ...host, blocked: target?.blocked ?? (target?.installationId ? undefined : 'offline') }
  }
  const host = selectable(raw.host)
  const stale = !legacyHere && (!route || route.installationId !== pinned)
  return {
    ...choice,
    hostChoice: {
      ...raw,
      busy: raw.busy || offer.busy,
      hosts: raw.hosts.map(selectable),
      host: stale ? { ...host, blocked: 'offline' as const } : host,
      setHostId: (hostId: ExecutionHostId) => {
        setPinned(routeOf(hostId)?.installationId)
        raw.setHostId(hostId)
      }
    }
  }
}
