import { useCallback, useContext, useMemo, useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useFocusEffect } from 'expo-router'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../../src/shared/execution-host/execution-host'
import { chatPaneKey } from '../../../../../../src/shared/agent-session/view/structured-agent-session-projection'
import { botGroupRouteHref } from '../../../../bots/bot-group-room-host'
import { useRouteHandoff } from '../../../../navigation/route-handoff'
import { botHomeWorktreeId, hostBotsKey, readHostBots } from '../../../../bots/host-bots-read'
import { useOpenBotHome } from '../../../../bots/use-open-bot-home'
import { openMobileStructuredSession } from '../../agent-session/open-mobile-structured-session'
import { useOpenMobileSession } from '../../../use-open-mobile-session'
import { useOpenMobileAutomations } from '../../../../automations/use-open-mobile-automations'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import { WorkspaceServerContext } from '../../../../worktree/execution-hosts/workspace-server-context'
import { publishHostBot, useHostBotsEntry } from '../../../../bots/host-bot-store'
import { refreshBotListing } from '../../../../bots/host-bot-listing-query'
import { MobileNewBotSheet } from '../../../../bots/MobileNewBotSheet'
import {
  MobileBotCardHostContext,
  type MobileBotCardHost,
  type MobileBotCardOfferEdit,
  type MobileBotCardRemoteDestination
} from './mobile-bot-card-host'
import { botCardChatOpener } from './mobile-bot-card-chat-open'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useOptionalHostProtocolGates } from '../../../../components/host-connection/host-protocol-gates-context'
import { useDirectPairingInstallations } from '../../../../host-descriptors/direct-pairing-installations'
import { useWorkspaceClient } from '../../../../worktree/execution-hosts/use-workspace-client'
import { useRelayHosts } from '../../../../worktree/execution-hosts/relay-hosts-feed'
import { rpcClientForExecutionHost } from '../../../../worktree/execution-hosts/execution-host-scoped-rpc-client'
import { acceptMobileRemoteBotOffer } from './mobile-bot-remote-offer-operations'

/** Gives a chat's bot cards their host, and holds New bot for an offer card's Edit: the computer is
 *  the one its proposer runs on, and the bot it makes answers that card. */
export function MobileBotCardHostProvider({
  client,
  hostId: pairedHostId,
  executionHost,
  hostTitle,
  children
}: {
  /** The chat's execution-host client. */
  client: RpcClient | null
  hostId: string
  executionHost: ExecutionHostId | undefined
  /** The paired computer's name. */
  hostTitle: string | null | undefined
  children: ReactNode
}): React.JSX.Element {
  const t = useMobileTranslation()
  const queryClient = useQueryClient()
  const server = useContext(WorkspaceServerContext)
  const [editing, setEditing] = useState<MobileBotCardOfferEdit | null>(null)
  const openMobileSession = useOpenMobileSession()
  const openMobileAutomations = useOpenMobileAutomations()
  const openBotHome = useOpenBotHome()
  const { pairedHostClient } = useWorkspaceClient(pairedHostId)
  const hostCapabilities = useOptionalHostProtocolGates()?.hostCapabilities ?? []
  const relayHosts = useRelayHosts(pairedHostClient, hostCapabilities, 'all')
  const directPairings = useDirectPairingInstallations()
  const resolveRemoteDestination = useCallback(
    (installationId: string): MobileBotCardRemoteDestination | null => {
      if (!pairedHostClient) {
        return null
      }
      const refreshListing = (exec: ExecutionHostId, target: RpcClient | null) => {
        if (!refreshBotListing(queryClient, pairedHostId, exec) && target) {
          void readHostBots(target, hostBotsKey(pairedHostId, exec), undefined, undefined, {
            installationId,
            bindPeer: true
          })
        }
      }
      const pairedInstallationId = directPairings.get(pairedHostId)?.installationId
      if (pairedInstallationId && pairedInstallationId === installationId) {
        const label = hostTitle?.trim() || t('bots.link.computer', 'your computer')
        return {
          executionHost: LOCAL_EXECUTION_HOST_ID,
          hostKey: hostBotsKey(pairedHostId, undefined),
          label,
          client: pairedHostClient,
          openBotHome: (bot: Parameters<typeof openBotHome>[1]) =>
            openBotHome({ pairedHostId, executionHost: LOCAL_EXECUTION_HOST_ID }, bot),
          refreshListing: () => refreshListing(LOCAL_EXECUTION_HOST_ID, pairedHostClient)
        }
      }
      const matches = (relayHosts ?? []).filter((entry) => entry.installationId === installationId)
      if (matches.length !== 1) {
        return null
      }
      const target = matches[0]
      const targetClient =
        target.relay === 'ready'
          ? rpcClientForExecutionHost(pairedHostClient, hostCapabilities, target.hostId)
          : null
      return {
        executionHost: target.hostId,
        hostKey: hostBotsKey(pairedHostId, target.hostId),
        label: target.label,
        client: targetClient,
        openBotHome: (bot: Parameters<typeof openBotHome>[1]) =>
          openBotHome({ pairedHostId, executionHost: target.hostId }, bot),
        refreshListing: () => refreshListing(target.hostId, targetClient)
      }
    },
    [
      pairedHostClient,
      directPairings,
      pairedHostId,
      hostTitle,
      t,
      relayHosts,
      hostCapabilities,
      openBotHome,
      queryClient
    ]
  )
  const router = useRouteHandoff()
  const chatOpener = useMemo(
    () =>
      botCardChatOpener({
        ready: async (bot, chatId, current) =>
          client
            ? openMobileStructuredSession({
                client,
                current,
                source: {
                  kind: 'history',
                  structuredSession: { sessionId: chatId, workspaceId: botHomeWorktreeId(bot) }
                }
              })
            : { kind: 'superseded' },
        show: (bot, chatId, opened) =>
          openMobileSession({
            hostId: pairedHostId,
            ...(executionHost ? { executionHost } : {}),
            worktreeId: opened.worktreeId,
            paneKey: chatPaneKey(chatId),
            name: bot.name
          }),
        room: ({ groupId, threadId }) =>
          router.push(botGroupRouteHref(pairedHostId, groupId, executionHost, threadId)),
        // Every bot a card names runs on this chat's computer, so its Home opens here, not through link lookup.
        home: (bot, current) =>
          openBotHome(
            { pairedHostId, executionHost: executionHost ?? LOCAL_EXECUTION_HOST_ID },
            bot,
            { current }
          )
      }),
    [client, pairedHostId, executionHost, openMobileSession, openBotHome, router]
  )
  // Leaving this chat drops an open still waiting on the host.
  useFocusEffect(useCallback(() => chatOpener.cancel, [chatOpener]))
  const host: MobileBotCardHost = useMemo(
    () => ({
      openBotChat: chatOpener.open,
      openBotHome: chatOpener.home,
      client,
      hostKey: hostBotsKey(pairedHostId, executionHost),
      pairedHostId,
      ...(executionHost ? { executionHost } : {}),
      hostLabel:
        (server ? server.name : hostTitle)?.trim() || t('bots.link.computer', 'your computer'),
      editOffer: setEditing,
      resolveRemoteDestination,
      ...(executionHost ? {} : { openAutomations: () => openMobileAutomations(pairedHostId) })
    }),
    [
      client,
      pairedHostId,
      executionHost,
      server,
      hostTitle,
      chatOpener,
      resolveRemoteDestination,
      openMobileAutomations,
      t
    ]
  )
  const editRemote = editing?.remoteDestination
  const liveRemoteDestination = editRemote
    ? (resolveRemoteDestination(editRemote.installationId) ?? editRemote.destination)
    : null
  const bots = useHostBotsEntry(
    editing ? (liveRemoteDestination ? liveRemoteDestination.hostKey : host.hostKey) : null
  )?.bots
  const hostId = liveRemoteDestination
    ? liveRemoteDestination.executionHost
    : (host.executionHost ?? LOCAL_EXECUTION_HOST_ID)
  const editHostLabel = liveRemoteDestination ? liveRemoteDestination.label : host.hostLabel
  const editClient = liveRemoteDestination ? liveRemoteDestination.client : host.client
  const editHostKey = liveRemoteDestination ? liveRemoteDestination.hostKey : host.hostKey
  return (
    <MobileBotCardHostContext.Provider value={host}>
      {children}
      {editing ? (
        <MobileNewBotSheet
          visible
          computerId={hostId}
          computers={[
            {
              id: hostId,
              hostId,
              label: editHostLabel,
              ...(editing.templatePackages ? { templatePackages: true } : {})
            }
          ]}
          botsOn={() => bots ?? []}
          clientFor={() => editClient}
          pairedClientFor={() => pairedHostClient ?? host.client}
          seed={editing}
          submitCreate={
            editRemote
              ? async (params) => {
                  const source = host.client
                  const currentDest = resolveRemoteDestination(editRemote.installationId)
                  if (!source || !currentDest?.client) {
                    throw new Error(
                      t('bots.new.hostUnreachable', 'Can’t reach {{host}}', {
                        host: currentDest?.label ?? editRemote.destination.label
                      })
                    )
                  }
                  try {
                    const settled = await acceptMobileRemoteBotOffer(
                      source,
                      currentDest.client,
                      editRemote.installationId,
                      editing.fromOffer,
                      params
                    )
                    editRemote.onAccepted(settled)
                    if (settled.result?.state === 'created') {
                      currentDest.refreshListing?.()
                    }
                    return null
                  } catch (caught) {
                    editRemote.onFailed?.()
                    throw caught
                  }
                }
              : undefined
          }
          onClose={() => setEditing(null)}
          onCreated={(bot) => {
            setEditing(null)
            publishHostBot(editHostKey, bot, queryClient)
          }}
        />
      ) : null}
    </MobileBotCardHostContext.Provider>
  )
}
