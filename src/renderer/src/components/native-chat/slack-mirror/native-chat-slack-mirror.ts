// A bot chat's Slack thread, read once per chat from the bot home's links, for its composer item and
// its message rows; rows read their own post from it, so no row subscribes to anything.
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import {
  useConfirmationDialog,
  type ConfirmationDialogContextValue
} from '@/lib/confirmation/confirmation-dialog-context'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { botHostTarget, callBotRpc, isSameBot } from '@/lib/bot-hosts'
import { readBots } from '@/lib/bot-catalog'
import { onBotsChanged } from '@/lib/bots-changed-window-event'
import { isReplyLost } from '@/runtime/rpc/calls/remembered-runtime-write'
import { isRuntimeRequestUnsent } from '@/runtime/rpc/calls/runtime-rpc-result'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { readFolderFromHost } from '@/store/folder-workspaces/folder-workspace-host-read'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { RpcSendParams } from '#shared/rpc-contract/rpc-send-params'
import type { Bot } from '#shared/bot-types'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import type { ExternalConversationLink } from '#shared/connectors/external-conversation-link'
import type { SlackMirrorStatus } from '#shared/connectors/connector-slack-mirror-contract'
import { slackMirrorAvailable } from '#shared/connectors/slack-mirror-state'
import { setSlackMirrorSwitch } from '#shared/connectors/slack-mirror-switch'
import { selectFolderWorkspaceOnHost } from '@/store/workspaces/catalog/folder-workspace-record-index'

type SlackMirrorMethod = Extract<keyof RpcResultByMethod, `connector.slackMirror.${string}`>

export type NativeChatSlackMirror = {
  /** The bot as the catalog has it now; null once it is gone. */
  bot: () => Bot | null
  botName: string
  sessionId: string
  link: ExternalConversationLink
  /** Some message of this chat is in the thread. */
  anyPosted: boolean
  /** False only when the change surely did not take and no later press replaced it. */
  setOn: (on: boolean) => Promise<boolean>
  post: (itemId: string, action: 'retry' | 'dismiss' | 'delete') => Promise<boolean>
  status: () => Promise<SlackMirrorStatus | null>
}

export const NativeChatSlackMirrorContext = createContext<NativeChatSlackMirror | null>(null)

export function useNativeChatSlackMirrorContext(): NativeChatSlackMirror | null {
  return useContext(NativeChatSlackMirrorContext)
}

/** The chat's Slack thread link, when it is a bot's and can post back; null otherwise. */
export function useNativeChatSlackMirror(
  bot: Bot | null,
  sessionId: string,
  isVisible: boolean
): NativeChatSlackMirror | null {
  const stored = useAppStore((state) =>
    bot
      ? mirrorLinkOf(
          selectFolderWorkspaceOnHost(state, bot.folderWorkspaceId, bot.hostId),
          sessionId
        )
      : null
  )
  const botId = bot?.id ?? null
  const hostId = bot?.hostId ?? null
  const botName = bot?.name ?? ''
  // Keyed on what the chat shows, as plain values: a re-read bot or a rewritten workspace record
  // with the same link facts must not re-render every row of the chat.
  const { linkJson, readLink } = useLinkReadOnThreadChanges(
    bot,
    sessionId,
    isVisible,
    stored ? JSON.stringify(stored) : null
  )
  return useMemo(() => {
    if (!linkJson || !botId || !hostId) {
      return null
    }
    const kept: ExternalConversationLink = JSON.parse(linkJson)
    const ref = { id: botId, hostId }
    const call = <Method extends SlackMirrorMethod>(
      method: Method,
      params: RpcSendParams<Method>
    ) => callBotRpc(ref, method, params)
    const ok = (answer: Promise<{ ok: boolean }>) =>
      answer.then((value) => value.ok).catch(() => false)
    return {
      bot: () => readBots().find((entry) => isSameBot(entry, ref)) ?? null,
      botName,
      sessionId,
      link: kept,
      anyPosted: Object.values(kept.mirrorPosts ?? {}).some((post) => post.state === 'posted'),
      setOn: (on) =>
        setSlackMirrorSwitch({
          chat: { hostId, botId, sessionId },
          on,
          send: async () => (await call('connector.slackMirror.set', { sessionId, on })).ok,
          readBack: readLink,
          failureOf: (error) =>
            isRuntimeRequestUnsent(error) ? 'unsent' : isReplyLost(error) ? 'lost' : 'refused'
        }),
      post: (itemId, action) =>
        ok(call('connector.slackMirror.post', { sessionId, itemId, action })),
      status: () =>
        call('connector.slackMirror.status', { sessionId })
          .then((answer) => answer.status)
          .catch(() => null)
    }
  }, [linkJson, readLink, botId, hostId, botName, sessionId])
}

function mirrorLinkOf(
  folder: FolderWorkspace | null | undefined,
  sessionId: string
): ExternalConversationLink | null {
  return (
    folder?.externalConversations?.find(
      (entry) => entry.sessionId === sessionId && slackMirrorAvailable(entry)
    ) ?? null
  )
}

// The host announces link writes only by a threads notice, so a shown chat reads its own link
// into local state on show and on that notice; keeping it out of the store spares the folder catalog.
function useLinkReadOnThreadChanges(
  bot: Pick<Bot, 'id' | 'hostId' | 'folderWorkspaceId'> | null,
  sessionId: string,
  isVisible: boolean,
  stored: string | null
): { linkJson: string | null; readLink: () => Promise<ExternalConversationLink | null> } {
  const botId = bot?.id ?? null
  const hostId = bot?.hostId ?? null
  const folderId = bot?.folderWorkspaceId ?? null
  const [read, setRead] = useState<{ key: string; json: string | null } | null>(null)
  const key = `${hostId}\0${botId}\0${folderId}\0${sessionId}`
  const linkJson = read?.key === key ? read.json : stored
  const latest = useRef(0)
  const shownKey = useRef(key)
  useLayoutEffect(() => {
    shownKey.current = key
  }, [key])
  const readLink = useCallback(async (): Promise<ExternalConversationLink | null> => {
    if (!botId || !hostId || !folderId) {
      return null
    }
    // A failed change can read back a chat this pane has left; that must not displace the shown one's.
    const mine = shownKey.current === key ? ++latest.current : null
    const folder = await readFolderFromHost(
      folderId,
      runtimeTargetEnvironmentId(botHostTarget(hostId))
    )
    const link = mirrorLinkOf(folder, sessionId)
    const json = link ? JSON.stringify(link) : null
    if (mine === latest.current) {
      setRead((prev) => (prev?.key === key && prev.json === json ? prev : { key, json }))
    }
    return link
  }, [key, botId, hostId, folderId, sessionId])
  // stored is a re-read trigger: a newer catalog list is checked against the host too.
  useEffect(() => {
    if (isVisible) {
      readLink().catch(() => {})
    }
  }, [readLink, isVisible, stored])
  useEffect(() => {
    if (!isVisible || !botId || !hostId) {
      return
    }
    return onBotsChanged(() => void readLink().catch(() => {}), hostId, {
      botId,
      kinds: ['threads']
    })
  }, [readLink, isVisible, botId, hostId])
  return { linkJson, readLink }
}

/** The confirm a rewind asks with: in a chat that posted to Slack it says those posts stay. */
export function useNativeChatRewindConfirm(): ConfirmationDialogContextValue {
  const confirm = useConfirmationDialog()
  const anyPosted = useNativeChatSlackMirrorContext()?.anyPosted === true
  return useCallback(
    (options) =>
      confirm(
        anyPosted
          ? {
              ...options,
              details: translate(
                'components.native-chat.slackMirror.rewindStays',
                'Messages already in Slack stay there.'
              )
            }
          : options
      ),
    [confirm, anyPosted]
  )
}
