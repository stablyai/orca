import { getPairedWebClientEnvironmentId } from '@/app-shell/platform/paired-web-client-host'
import { readLocalPeerFingerprint } from '@/lib/agent-session/open/remote-paired-server-redirect'
import { refreshBotHost } from '@/lib/bot-catalog'
import {
  readBotHostState,
  readHostBots,
  readUpdateNeededBotHosts
} from '@/lib/bot-catalog-snapshot'
import { botHostTarget, callBotRpc } from '@/lib/bot-hosts'
import {
  logBotDeepLinkOutcome,
  sayPinnedBotItemNotOpened,
  type BotDeepLinkOutcomeLog,
  type PinnedBotItemProblem
} from '@/lib/bot-link-open-feedback'
import { pinnedLinkHost, type PinnedLinkHostState } from '@/lib/bots/links/pinned-link-host'
import { showOpenRequestFailedToast } from '@/lib/open-request-failure-toast'
import { isSharedBotPlaceholder } from '@/lib/shared-bot-placeholder'
import { routeBotOpen } from '@/lib/workspace/ownership/route-bot-open'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { readSharedBotHosts } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { useAppStore } from '@/store'
import type { PinnedBotItemLink } from '#shared/bot-deep-link'
import type { Bot } from '#shared/bot-types'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import {
  isRuntimeHostContactRevokedVerdict,
  runtimeHostContactForEntry
} from '#shared/remote-runtime/host-status/runtime-host-contact'
import { seedBotItemView } from '../use-bot-item-view'
import { openBotItem, runBotItemLinkOpen } from './bot-item-open'

function hostState(hostId: ExecutionHostId): PinnedLinkHostState {
  return readBotHostState(hostId) === 'live'
    ? 'live'
    : readUpdateNeededBotHosts().includes(hostId)
      ? 'update-needed'
      : 'away'
}

function isRevoked(hostId: ExecutionHostId): boolean {
  const environmentId = runtimeTargetEnvironmentId(botHostTarget(hostId))
  const entry = environmentId
    ? useAppStore.getState().runtimeStatusByEnvironmentId.get(environmentId)
    : undefined
  return (
    entry !== undefined && isRuntimeHostContactRevokedVerdict(runtimeHostContactForEntry(entry))
  )
}

type Outcome = 'opened' | 'routed' | 'cancelled' | 'failed' | PinnedBotItemProblem

async function openOnItsComputer(
  { botId, pin }: PinnedBotItemLink,
  signal: AbortSignal,
  openPage: (bot: Bot) => boolean
): Promise<Outcome> {
  const localFingerprint = await readLocalPeerFingerprint(signal)
  if (signal.aborted) {
    return 'cancelled'
  }
  const state = useAppStore.getState()
  const host = pinnedLinkHost(
    { botId, pin },
    {
      localFingerprint,
      webServerId: getPairedWebClientEnvironmentId(state),
      environments: state.runtimeEnvironments,
      sharedHosts: readSharedBotHosts(),
      stateOf: hostState
    }
  )
  if (host.kind === 'unknown') {
    return 'failed'
  }
  if (host.kind === 'unpaired') {
    return host
  }
  const { hostId, shared } = host
  if (host.kind !== 'live') {
    return { kind: isRevoked(hostId) ? 'refused' : host.kind, hostId }
  }
  const missing: PinnedBotItemProblem = shared
    ? { kind: 'not-shared' }
    : { kind: 'missing', hostId }
  const read = await callBotRpc<'bots.items.owner.show', { item: object }>(
    { hostId },
    'bots.items.owner.show',
    // A share answers only for its own agent, so it must be named.
    { item: pin.itemUid, newest: true, ...(shared ? { botId } : {}) }
  ).catch((error: unknown): Outcome => {
    const code = error instanceof RuntimeRpcCallError ? error.code : null
    if (code === 'not_found') {
      return missing
    }
    if (code === 'forbidden' || code === 'unauthorized' || isRevoked(hostId)) {
      return { kind: 'refused', hostId }
    }
    return hostState(hostId) === 'live' ? 'failed' : { kind: 'away', hostId }
  })
  if (signal.aborted) {
    return 'cancelled'
  }
  if (typeof read === 'string' || !('item' in read)) {
    return read
  }
  if (read.item.uid !== pin.itemUid) {
    return missing
  }
  const ownerId = read.item.owner.botId
  const findOwner = () =>
    readHostBots(hostId).find((bot) => bot.id === ownerId && !isSharedBotPlaceholder(bot))
  await Promise.all([
    findOwner() ? undefined : refreshBotHost(hostId),
    state.fetchFolderWorkspaces({
      runtimeEnvironmentId: runtimeTargetEnvironmentId(botHostTarget(hostId))
    })
  ])
  if (signal.aborted) {
    return 'cancelled'
  }
  const owner = findOwner()
  if (!owner) {
    return hostState(hostId) === 'live'
      ? { kind: 'agent-missing', hostId }
      : { kind: 'away', hostId }
  }
  if (routeBotOpen(owner, { kind: 'item', uid: pin.itemUid })) {
    return 'routed'
  }
  if (!openPage(owner)) {
    return signal.aborted ? 'cancelled' : 'failed'
  }
  seedBotItemView(owner, read)
  openBotItem(owner, pin.itemUid, ownerId)
  return 'opened'
}

/** Opens the one item a link is pinned to, on the one computer it names, or says why it can't. */
export function openPinnedBotItem(link: PinnedBotItemLink): Promise<void> {
  const { botId, botItem, pin } = link
  const log = (outcome: BotDeepLinkOutcomeLog, error?: unknown): void =>
    logBotDeepLinkOutcome('bot-item', outcome, { botId, botItem }, error)
  return runBotItemLinkOpen(
    [botId, 'item', pin.itemUid, pin.host],
    async (signal, openPage) => {
      const outcome = await openOnItsComputer(link, signal, openPage)
      if (typeof outcome !== 'string') {
        sayPinnedBotItemNotOpened(outcome)
        log('failed')
        return
      }
      if (outcome === 'failed') {
        showOpenRequestFailedToast()
      }
      log(outcome)
    },
    { supersede: true }
  ).catch((error: unknown) => {
    showOpenRequestFailedToast()
    log('failed', error)
  })
}
