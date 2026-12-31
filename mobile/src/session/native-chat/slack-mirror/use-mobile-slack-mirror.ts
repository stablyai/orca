// The open bot chat's Slack thread on the phone: read with the bot home's links, re-read when the
// host says its threads changed (a post's state is one), and acted on through the host.
import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { AppState } from 'react-native'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import type { ConnectionState } from '../../../transport/connection/connection-state'
import { startHostBotRefresh } from '../../../bots/core/host-bot-refresh'
import { readHostMethodReply } from '../../../host-screen/sidebar-feed/host-sidebar-feed-operations'
import type { SlackMirrorStatus } from '#shared/connectors/connector-slack-mirror-contract'
import { slackMirrorAvailable } from '#shared/connectors/slack-mirror-state'
import { setSlackMirrorSwitch } from '#shared/connectors/slack-mirror-switch'
import {
  RUNTIME_ENVIRONMENT_ASLEEP_ERROR_CODE,
  RUNTIME_ENVIRONMENT_WAKING_ERROR_CODE
} from '#shared/remote-runtime/recipe-vm-wake'
import { isHostNotConnectedError } from '../../../query/host-query-errors'
import { isWriteUnconfirmed } from '../../../transport/rpc/remembered-write'
import { RpcIncompatibleReplyError } from '../../../transport/rpc/rpc-incompatible-reply-error'
import { RpcRefusedError } from '../../../transport/rpc/rpc-refused-error'
import {
  slackMirrorLinksRead,
  slackMirrorPost,
  slackMirrorSet,
  slackMirrorStatusRead,
  type MobileSlackMirrorLink
} from './mobile-slack-mirror-operations'

export type MobileSlackMirror = {
  botName: string
  link: MobileSlackMirrorLink
  /** False only when the change surely did not take and no later press replaced it. */
  setOn: (on: boolean) => Promise<boolean>
  post: (itemId: string, action: 'retry' | 'dismiss' | 'delete') => Promise<void>
  status: () => Promise<SlackMirrorStatus | null>
  /** Opens the chat's Slack sheet, which the session screen draws. */
  openSheet: () => void
}

/** What a paired desktop answers for a forwarded call once its connection to the server ends. */
const RELAY_ENDED_CODES = new Set([
  'remote_runtime_unavailable',
  'invalid_runtime_response',
  RUNTIME_ENVIRONMENT_ASLEEP_ERROR_CODE,
  RUNTIME_ENVIRONMENT_WAKING_ERROR_CODE
])

/** The host may have made the change. */
function isAnswerLost(error: unknown): boolean {
  return (
    isWriteUnconfirmed(error) ||
    error instanceof RpcIncompatibleReplyError ||
    (error instanceof RpcRefusedError && RELAY_ENDED_CODES.has(error.code))
  )
}

/** Stands in while no chat is connected. */
const readNoLink = (): Promise<MobileSlackMirrorLink | null> =>
  Promise.reject(new Error('slack_link_unread'))

export const MobileSlackMirrorContext = createContext<MobileSlackMirror | null>(null)

export function useMobileSlackMirrorContext(): MobileSlackMirror | null {
  return useContext(MobileSlackMirrorContext)
}

export function useMobileSlackMirror(
  bot: { id: string; name: string; folderWorkspaceId: string } | null,
  hostId: string,
  client: RpcClient | null,
  connState: ConnectionState,
  sessionId: string | null,
  openSheet: () => void
): MobileSlackMirror | null {
  const [link, setLink] = useState<MobileSlackMirrorLink | null>(null)
  const readRef = useRef(readNoLink)
  const folderId = bot?.folderWorkspaceId ?? null
  const botId = bot?.id ?? null
  useEffect(() => {
    if (!client || !folderId || !botId || !sessionId || connState !== 'connected') {
      setLink(null)
      return
    }
    let current = true
    let issued = 0
    let lastApplied = 0
    const read = async (): Promise<MobileSlackMirrorLink | null> => {
      const readId = ++issued
      const reply = await slackMirrorLinksRead.request(client)
      const answer = readHostMethodReply(reply, slackMirrorLinksRead.interpret)
      if (answer.kind !== 'answered') {
        return readNoLink()
      }
      const found =
        (answer.value[folderId] ?? []).find(
          (entry) =>
            entry.sessionId === sessionId &&
            entry.bot.botId === botId &&
            slackMirrorAvailable(entry)
        ) ?? null
      // A multipart folder list can finish after a newer thread update.
      if (current && readId >= lastApplied) {
        lastApplied = readId
        setLink(found)
      }
      return found
    }
    readRef.current = read
    const stop = startHostBotRefresh({
      client,
      appState: AppState,
      refresh: () => void read().catch(() => {}),
      listed: () => lastApplied > 0,
      interest: () => ({ kinds: ['threads'] })
    })
    return () => {
      current = false
      readRef.current = readNoLink
      stop()
    }
  }, [client, folderId, botId, sessionId, connState])
  const botName = bot?.name ?? ''
  return useMemo(() => {
    if (
      !client ||
      !link ||
      !sessionId ||
      !botId ||
      link.sessionId !== sessionId ||
      link.bot.botId !== botId
    ) {
      return null
    }
    const reread = () => void readRef.current().catch(() => {})
    return {
      botName,
      link,
      openSheet,
      setOn: (on) =>
        setSlackMirrorSwitch({
          chat: { hostId, botId, sessionId },
          on,
          send: async () => {
            const reply = await slackMirrorSet.request(
              client,
              { sessionId, on },
              { failWhenDisconnected: true }
            )
            const { ok } = slackMirrorSet.interpret(reply)
            if (ok) {
              reread()
            }
            return ok
          },
          readBack: readRef.current,
          failureOf: (error) =>
            isAnswerLost(error) ? 'lost' : isHostNotConnectedError(error) ? 'unsent' : 'refused'
        }),
      post: (itemId, action) =>
        slackMirrorPost.request(client, { sessionId, itemId, action }).then(reread, reread),
      status: async () => {
        try {
          const reply = await slackMirrorStatusRead.request(client, { sessionId })
          return slackMirrorStatusRead.interpret(reply).status
        } catch {
          return null
        }
      }
    }
  }, [hostId, client, link, sessionId, botId, botName, openSheet])
}
