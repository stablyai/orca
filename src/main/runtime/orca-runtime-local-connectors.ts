// The local connector hosts a runtime holds (Telegram, Feishu/Lark, DingTalk, iMessage), each lazily
// installed by connector-host-install, and what a deleted agent takes away from them.
import type { DingTalkHostService, InstalledDingTalkHost } from '../dingtalk/dingtalk-host-install'
import type { IMessageHost } from '../imessage/imessage-host'
import type { InstalledLarkHost, LarkHostService } from '../lark/lark-host-install'
import type { InstalledTelegramHost, TelegramHostService } from '../telegram/telegram-host-install'
import { OrcaRuntimeWithBotTeamShare } from './orca-runtime-bot-team-share'

export abstract class OrcaRuntimeWithLocalConnectors extends OrcaRuntimeWithBotTeamShare {
  /** Local Telegram host lifecycle manager; lazily initialized once configured or setup starts. */
  telegramHost: TelegramHostService | null = null
  telegramHostLifecycle: Omit<InstalledTelegramHost, 'stop'> | null = null
  /** Local Feishu/Lark host lifecycle manager; lazily initialized once a bot has a Lark app or setup starts. */
  larkHost: LarkHostService | null = null
  larkHostLifecycle: Omit<InstalledLarkHost, 'stop'> | null = null
  /** Local DingTalk host lifecycle manager; lazily initialized once a bot has a DingTalk robot or setup starts. */
  dingtalkHost: DingTalkHostService | null = null
  dingtalkHostLifecycle: Omit<InstalledDingTalkHost, 'stop'> | null = null
  imessageHost: IMessageHost | null = null

  /** A deleted agent's local connector credentials and state go with it. */
  protected forgetLocalConnectorBot(botId: string): void {
    void (
      this.telegramHost
        ? this.telegramHost.forgetBot(botId)
        : this.telegramHostLifecycle?.startIfConfigured().then((h) => h?.forgetBot(botId))
    )?.catch(() => undefined)
    void this.larkHost?.forgetBot(botId).catch(() => undefined)
    void this.dingtalkHost?.forgetBot(botId).catch(() => undefined)
  }
}
