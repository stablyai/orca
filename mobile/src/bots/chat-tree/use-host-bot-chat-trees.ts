import { useEffect, useMemo, useRef, useState } from 'react'
import { AppState } from 'react-native'
import {
  BOT_WORK_KINDS,
  botChangeConcerns,
  readBotChangeScope
} from '../../../../src/shared/bots/core/bot-change-scope'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import { subscribeSharedClientEvents } from '../../transport/connection/shared-client-events'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { rpcClientForExecutionHost } from '../../worktree/execution-hosts/execution-host-scoped-rpc-client'
import type { HostBotListing } from '../host-bot-listing'
import { hostBotFoldKey } from '../host-bot-fold-key'
import { useBotChatFolds } from './bot-chat-fold-store'
import { useBotChatSteps } from './bot-chat-steps-store'
import {
  hostBotTreeKey,
  startBotChatTreeReads,
  type HostBotChatTrees,
  type WantedBotChatTree
} from './bot-chat-tree-reads'
import type { HostBotSectionInputs } from '../host-bot-entries'

const NO_TREES: HostBotChatTrees = new Map()

/** What the Bots list draws chats from: each unfolded bot's chats, and this phone's folds and steps. */
export function useHostBotChatListInputs(args: {
  client: RpcClient | null
  pairedHostId: string | undefined
  hostCapabilities: readonly string[]
  listings: readonly HostBotListing[]
  opens: ReadonlySet<string>
  pausedOpen: boolean
  paused?: boolean
}): Pick<HostBotSectionInputs, 'pairedHostId' | 'chatTrees' | 'chatFolds' | 'chatSteps'> {
  const chatTrees = useHostBotChatTrees(args)
  const chatFolds = useBotChatFolds()
  const chatSteps = useBotChatSteps()
  const pairedHostId = args.pairedHostId ?? ''
  return useMemo(
    () => ({ pairedHostId, chatTrees, chatFolds, chatSteps }),
    [pairedHostId, chatTrees, chatFolds, chatSteps]
  )
}

/** An open bot's chats or a folded bot's assigned workspace placement; a paused bot's while Paused is open.
 *  The paired host's bots re-read on a botsChanged that names them, a reconnect and the foreground;
 *  another server's, with each read of its listing (it sends the phone no notices). */
export function useHostBotChatTrees(args: {
  client: RpcClient | null
  hostCapabilities: readonly string[]
  listings: readonly HostBotListing[]
  opens: ReadonlySet<string>
  pausedOpen: boolean
  paused?: boolean
}): HostBotChatTrees {
  const { client, hostCapabilities, listings, opens, pausedOpen, paused = false } = args
  const [trees, setTrees] = useState<HostBotChatTrees>(NO_TREES)
  const [reads] = useState(() => startBotChatTreeReads(setTrees))
  // The listing each server's bots were last read for: its `bots` list is new only on a read.
  const readFor = useRef(new Map<ExecutionHostId, unknown>())

  useEffect(() => () => reads.stop(), [reads])

  useEffect(() => {
    if (paused) {
      reads.stop()
      return
    }
    const wanted = new Map<string, WantedBotChatTree>()
    const reread: ExecutionHostId[] = []
    for (const listing of listings) {
      if (!client || listing.kind !== 'listed' || listing.offline) {
        continue
      }
      const { hostId } = listing
      const hostClient =
        hostId === LOCAL_EXECUTION_HOST_ID
          ? client
          : rpcClientForExecutionHost(client, hostCapabilities, hostId)
      if (!hostClient) {
        continue
      }
      for (const bot of listing.bots) {
        const folded = !opens.has(hostBotFoldKey(hostId, bot.folderWorkspaceId))
        const key = hostBotTreeKey(hostId, bot.id)
        const prior = trees.get(key)
        // Hosts predating the listing hint can still refresh links discovered while open.
        const hasLinks =
          bot.hasChatWorkspaceLinks ??
          (prior && prior !== 'loading' && prior.workspaceLinks?.length)
        if ((!folded || hasLinks) && (!bot.paused || pausedOpen)) {
          wanted.set(key, { hostId, botId: bot.id, client: hostClient, folded })
        }
      }
      if (hostId !== LOCAL_EXECUTION_HOST_ID && readFor.current.get(hostId) !== listing.bots) {
        readFor.current.set(hostId, listing.bots)
        reread.push(hostId)
      }
    }
    reads.want(wanted)
    reads.readWhere((bot) => reread.includes(bot.hostId))
  }, [reads, client, hostCapabilities, listings, opens, pausedOpen, paused, trees])

  useEffect(() => {
    if (!client || paused) {
      return
    }
    const readPaired = (which: (bot: WantedBotChatTree) => boolean) =>
      reads.readWhere((bot) => bot.hostId === LOCAL_EXECUTION_HOST_ID && which(bot))
    const foreground = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        readPaired(() => true)
      }
    })
    const unsubscribe = subscribeSharedClientEvents(client, (event) => {
      // In the background it waits for the foreground's read.
      if (AppState.currentState !== 'active') {
        return
      }
      if (event.type === 'ready' && 'replayed' in event) {
        readPaired(() => true)
      } else if (event.type === 'agentListChanged') {
        const botIds = readAgentListChangedBotIds(event)
        if (!botIds) {
          readPaired(() => true)
        } else if (botIds.size > 0) {
          readPaired(({ botId }) => botIds.has(botId))
        }
      } else if (event.type === 'botsChanged') {
        const scope = readBotChangeScope(event)
        readPaired(({ botId, folded }) =>
          botChangeConcerns(scope, {
            botId,
            kinds: folded ? ['workspaceLinks', 'chats'] : BOT_WORK_KINDS
          })
        )
      }
    })
    return () => {
      foreground.remove()
      unsubscribe()
    }
  }, [reads, client, paused])

  return trees
}

function readAgentListChangedBotIds(event: unknown): ReadonlySet<string> | undefined {
  if (
    !event ||
    typeof event !== 'object' ||
    !('botIds' in event) ||
    !Array.isArray(event.botIds) ||
    !event.botIds.every((id): id is string => typeof id === 'string')
  ) {
    return undefined
  }
  return new Set(event.botIds)
}
