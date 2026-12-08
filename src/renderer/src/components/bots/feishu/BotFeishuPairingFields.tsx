// @protected-copy scope=file
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  openOwnedHttpLink,
  type HttpLinkSourceOwner
} from '@/lib/browser/navigation/http-link-routing'
import { useTranslate } from '@/i18n/use-translate'
import { FEISHU_APP_ID } from '../../../../../shared/bots/feishu-local'
import type { Bot } from '../../../../../shared/bot-types'
import { feishuCall } from './feishu-local-client'

export function BotFeishuPairingFields({
  bot,
  appId,
  sourceOwner,
  onError,
  onSuccess
}: {
  bot: Bot
  appId: string | undefined
  sourceOwner: HttpLinkSourceOwner
  onError: () => void
  onSuccess?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [busy, setBusy] = useState(false)
  const startPairing = async (): Promise<void> => {
    setBusy(true)
    try {
      await feishuCall(bot, 'startPairing', { botId: bot.id })
      onSuccess?.()
    } catch {
      onError()
    }
    setBusy(false)
  }
  return (
    <div className="grid gap-2 rounded-md border p-3">
      <p className="text-xs text-muted-foreground">
        {t(
          'bots.feishu.awaitingPairHelp',
          'In the Feishu developer console, grant these permissions under App identity (tenant): im:message, im:message.p2p_msg:readonly, im:message.group_at_msg:readonly, im:message:send_as_bot, im:resource (images and files), im:message.reactions:write_only and im:message.reactions:read (message reactions). Then set Receive message (im.message.receive_v1) to receive events through a long connection, publish the app, and note that admin approval may take a while.'
        )}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={busy} onClick={() => void startPairing()}>
          {t('bots.feishu.startPairing', 'Start pairing')}
        </Button>
        {appId && FEISHU_APP_ID.test(appId) ? (
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              openOwnedHttpLink(
                `https://open.feishu.cn/app/${encodeURIComponent(appId)}/baseinfo`,
                {
                  sourceOwner,
                  forceSystemBrowser: true
                }
              )
            }
          >
            {t('bots.feishu.openAppConsole', 'Open app console')}
          </Button>
        ) : null}
      </div>
    </div>
  )
}

export function BotFeishuPairingCode({
  text,
  appId,
  sourceOwner,
  onError
}: {
  text: string
  appId: string | undefined
  sourceOwner: HttpLinkSourceOwner
  onError: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="space-y-2">
      <code className="block select-all break-all rounded-md bg-muted p-2 text-xs">{text}</code>
      <div className="flex gap-2">
        <Button
          size="sm"
          variant="outline"
          onClick={() => void window.api.ui.writeClipboardText(text).catch(() => onError())}
        >
          {t('bots.feishu.copyCode', 'Copy code')}
        </Button>
        {appId && FEISHU_APP_ID.test(appId) ? (
          <Button
            size="sm"
            onClick={() =>
              openOwnedHttpLink(
                `https://applink.feishu.cn/client/bot/open?appId=${encodeURIComponent(appId)}`,
                { sourceOwner, forceSystemBrowser: true }
              )
            }
          >
            {t('bots.feishu.openDm', 'Open Feishu DM')}
          </Button>
        ) : null}
      </div>
    </div>
  )
}
