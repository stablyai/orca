// Reads a native Bot chat's external link status and paired connected Feishu / Lark apps,
// and invokes `bots.chats.continueInConnector` with optional `appId` targeting.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { botHostTarget, callBotRpc } from '@/lib/bot-hosts'
import { useBotLark } from '@/lib/bot-lark-state'
import { onBotsChanged } from '@/lib/bots-changed-window-event'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { readFolderFromHost } from '@/store/folder-workspaces/folder-workspace-host-read'
import { selectFolderWorkspaceOnHost } from '@/store/folder-workspaces/folder-workspace-record-index'
import { botLarkApps, type Bot } from '../../../../../../shared/bot-types'
import type { LarkRegion } from '../../../../../../shared/connector-bot-lark-contract'
import type { ExternalConversationLink } from '../../../../../../shared/connectors/external-conversation-link'
import type { FolderWorkspace } from '../../../../../../shared/folder-workspaces/folder-workspace-types'

export type ContinueImBrandKind = LarkRegion

export type ContinueImTarget = {
  id: string
  channel: 'lark'
  kind: ContinueImBrandKind
  appId: string
  subtitle?: string
}

type ContinueRpcResult =
  | {
      status: 'continued'
      channel: 'lark'
      appId?: string
      botId: string
      botName: string
      sessionId: string
      externalId: string
      title: string
      alreadyLinked: false
    }
  | {
      status: 'already_linked'
      channel: ExternalConversationLink['source']
      botId: string
      botName: string
      sessionId: string
      externalId: string
      alreadyLinked: true
    }

function findSessionLink(
  folder: FolderWorkspace | null | undefined,
  sessionId: string,
  botId: string
): ExternalConversationLink | null {
  return (
    folder?.externalConversations?.find(
      (entry) => entry.sessionId === sessionId && entry.bot?.botId === botId
    ) ?? null
  )
}

function larkAppIdFromExternalId(externalId: string): string | null {
  const sep = externalId.indexOf(':')
  return sep > 0 ? externalId.slice(0, sep) : null
}

async function submitContinueInTarget(params: {
  bot: Bot
  sessionId: string
  target: ContinueImTarget
  refreshLink: () => void
  setSubmitting: (value: boolean) => void
  t: ReturnType<typeof useTranslate>
}): Promise<void> {
  const { bot, sessionId, target, refreshLink, setSubmitting, t } = params
  setSubmitting(true)
  try {
    const result = await callBotRpc<ContinueRpcResult>(bot, 'bots.chats.continueInConnector', {
      botId: bot.id,
      chatId: sessionId,
      channel: target.channel,
      appId: target.appId
    })
    refreshLink()
    if (result.alreadyLinked) {
      toast.info(t('bots.chats.continueInIm.alreadySynced', 'This chat is already synced to IM.'))
    } else if (target.kind === 'lark') {
      toast.success(
        t(
          'bots.chats.continueInIm.continuedLarkIntl',
          'Sent to your Lark DM topic. Replies now stay in sync.'
        )
      )
    } else {
      toast.success(
        t(
          'bots.chats.continueInIm.continuedFeishu',
          'Sent to your Feishu DM topic. Replies now stay in sync.'
        )
      )
    }
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : t('bots.chats.continueInIm.failed', 'Could not continue this chat in IM.')
    toast.error(message)
  } finally {
    setSubmitting(false)
  }
}

const FOLDER_HOST_FIELDS = ['folderWorkspaces', 'repos', 'projectGroups'] as const

export function useContinueInImState(bot: Bot, sessionId: string) {
  const t = useTranslate()
  const storedLink = useAppStoreFields(FOLDER_HOST_FIELDS, (state) =>
    findSessionLink(
      selectFolderWorkspaceOnHost(state, bot.folderWorkspaceId, bot.hostId),
      sessionId,
      bot.id
    )
  )
  const storedJson = storedLink ? JSON.stringify(storedLink) : null
  const [hostLink, setHostLink] = useState<{ key: string; json: string | null } | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const key = `${bot.hostId}\0${bot.id}\0${bot.folderWorkspaceId}\0${sessionId}`
  const linkJson = hostLink?.key === key ? hostLink.json : storedJson
  const link = useMemo<ExternalConversationLink | null>(() => {
    if (!linkJson) {
      return null
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: linkJson is serialized from ExternalConversationLink in this hook.
    return JSON.parse(linkJson) as ExternalConversationLink
  }, [linkJson])

  const configuredLarkApps = botLarkApps(bot)
  const shouldReadLark = !bot.paused && configuredLarkApps.length > 0
  const larkView = useBotLark(bot.hostId, shouldReadLark)
  const linkSeq = useRef(0)
  const activeKeyRef = useRef(key)

  useEffect(() => {
    activeKeyRef.current = key
  }, [key])

  const refreshLink = useCallback(() => {
    if (activeKeyRef.current !== key) {
      return
    }
    const mine = ++linkSeq.current
    void readFolderFromHost(
      bot.folderWorkspaceId,
      runtimeTargetEnvironmentId(botHostTarget(bot.hostId))
    )
      .then((folder) => {
        if (activeKeyRef.current !== key || mine !== linkSeq.current) {
          return
        }
        const found = findSessionLink(folder, sessionId, bot.id)
        const json = found ? JSON.stringify(found) : null
        setHostLink((prev) => (prev?.key === key && prev.json === json ? prev : { key, json }))
      })
      .catch(() => undefined)
  }, [bot.folderWorkspaceId, bot.hostId, bot.id, key, sessionId])

  useEffect(() => {
    refreshLink()
  }, [refreshLink, storedJson])

  useEffect(() => {
    return onBotsChanged(refreshLink, bot.hostId, {
      botId: bot.id,
      kinds: ['threads']
    })
  }, [bot.hostId, bot.id, refreshLink])

  const { targets, liveRegions } = useMemo(() => {
    const regions: Record<string, LarkRegion> = {}
    const connected: ContinueImTarget[] = []
    if (shouldReadLark && larkView.status === 'ready') {
      for (const app of larkView.lark.apps) {
        if (app.botId !== bot.id) {
          continue
        }
        regions[app.appId] = app.region
        if (app.ownerOpenId && app.wsState === 'connected') {
          const subtitle = app.tenantName?.trim() || app.botName?.trim() || undefined
          connected.push({
            id: `lark:${app.appId}`,
            channel: 'lark',
            kind: app.region,
            appId: app.appId,
            ...(subtitle ? { subtitle } : {})
          })
        }
      }
    }
    return { targets: connected, liveRegions: regions }
  }, [bot.id, larkView, shouldReadLark])

  const syncedBrandKind = useMemo<ContinueImBrandKind | null>(() => {
    if (!link || link.source !== 'lark') {
      return null
    }
    const appId = larkAppIdFromExternalId(link.externalId)
    if (appId) {
      const region =
        liveRegions[appId] ?? configuredLarkApps.find((entry) => entry.appId === appId)?.region
      if (region === 'lark') {
        return 'lark'
      }
    }
    return 'feishu'
  }, [configuredLarkApps, link, liveRegions])

  const continueInTarget = useCallback(
    async (target: ContinueImTarget) => {
      if (submitting || link) {
        return
      }
      await submitContinueInTarget({ bot, sessionId, target, refreshLink, setSubmitting, t })
    },
    [bot, link, refreshLink, sessionId, submitting, t]
  )

  return {
    link,
    syncedBrandKind,
    targets,
    submitting,
    continueInTarget
  }
}
