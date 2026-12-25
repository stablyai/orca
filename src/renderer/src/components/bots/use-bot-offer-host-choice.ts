import { useEffect, useState } from 'react'
import { createBot, useHostBots } from '@/lib/bot-catalog'
import type { Bot } from '../../../../shared/bot-types'
import type { BotProposal } from '../../../../shared/bots/bot-proposal'
import {
  LOCAL_EXECUTION_HOST_ID,
  UNRESOLVED_OWNER_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { BotCreateParams } from '../../../../shared/rpc-contract/bots-params'
import { useBotCreateHost, type BotCreateHost } from './create/bot-create-hosts'
import { openRemoteOfferBot, type BotOfferRoute } from './bot-offer-acceptance'
import { useNewBotShare, type NewBotShareChoice } from './NewBotSharePicker'

/** New bot opened from an offer card: the computers that can accept it, and the card's accept. */
export type BotOfferDialogAcceptance = {
  sourceHostId: ExecutionHostId
  initial: BotOfferRoute
  explicit: boolean
  routes: readonly BotOfferRoute[]
  busy: boolean
  /** What the owner chose on the card to share from another bot; the dialog's choice starts there. */
  share?: NewBotShareChoice | null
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
  const hostBots = useHostBots(raw.host.hostId)
  // The dialog's own "creating", kept here so the share picker is disabled with the other fields.
  const [creating, setCreating] = useState(false)
  // The offer's source reserves the create too, so it must take the choice as well as the computer
  // making the bot.
  const share = useNewBotShare({
    hostId: raw.host.hostId,
    bots: hostBots,
    initial: offer?.share,
    sourceHostId: offer?.sourceHostId,
    disabled: creating
  })
  const withShare = (params: BotCreateParams): BotCreateParams =>
    share.shareFrom ? { ...params, shareFrom: share.shareFrom } : params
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
    hostBots,
    creating,
    setCreating,
    sharePicker: share.picker,
    shareDirty: share.dirty,
    shareReset: share.reset,
    create: (hostId: ExecutionHostId, params: BotCreateParams): Promise<Bot | null> =>
      offer ? offer.submit(route, withShare(params)) : createBot(hostId, withShare(params)),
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
