// Unclaimed-bot pairing-code matching, serialized owner claims, and unclaimed sender notices.
import type { WeComBotCredential, WeComBotCredentialPatch } from './wecom-credential-store'
import type { WeComTransport } from './wecom-transport'
import { sendMarkdownWeCom } from './wecom-prompt-format'

export type WeComPairingClaimDeps = {
  getCredential: (botWid: string) => WeComBotCredential | undefined
  updateCredential: (
    botWid: string,
    patch: WeComBotCredentialPatch,
    expected?: (existing: WeComBotCredential) => boolean
  ) => Promise<WeComBotCredential | null>
  pairing: {
    matches(botWid: string, text: string): boolean
    clear(botWid: string): void
  }
  onOwnerPaired?: (
    botId: string,
    botWid: string,
    ownerUserId: string,
    ownerName?: string
  ) => Promise<void>
  onStateChanged?: () => void
}

export class WeComPairingClaimHandler {
  private readonly claimChains = new Map<string, Promise<unknown>>()
  private readonly unclaimedNoticeAt = new Map<string, number>()

  constructor(private readonly deps: WeComPairingClaimDeps) {}

  get pendingClaims(): Promise<unknown>[] {
    return [...this.claimChains.values()]
  }

  clearBot(botWid: string): void {
    for (const key of Array.from(this.unclaimedNoticeAt.keys())) {
      if (key.startsWith(`${botWid}:`)) {
        this.unclaimedNoticeAt.delete(key)
      }
    }
  }

  private claimOwner(
    cred: WeComBotCredential,
    senderUserId: string,
    ownerName?: string
  ): Promise<boolean> {
    const prev = this.claimChains.get(cred.botWid) ?? Promise.resolve()
    const next = prev.then(
      () => this.claimOwnerExclusive(cred.botWid, senderUserId, ownerName),
      () => this.claimOwnerExclusive(cred.botWid, senderUserId, ownerName)
    )
    const settled = next.catch(() => undefined)
    this.claimChains.set(cred.botWid, settled)
    void settled.then(() => {
      if (this.claimChains.get(cred.botWid) === settled) {
        this.claimChains.delete(cred.botWid)
      }
    })
    return next
  }

  private async claimOwnerExclusive(
    botWid: string,
    senderUserId: string,
    ownerName?: string
  ): Promise<boolean> {
    const latest = this.deps.getCredential(botWid)
    if (latest?.ownerUserId) {
      return false
    }
    const patch: WeComBotCredentialPatch = {
      ownerUserId: senderUserId,
      ...(ownerName ? { ownerName } : {})
    }
    const updated = await this.deps.updateCredential(botWid, patch, (cur) => !cur.ownerUserId)
    if (!updated || updated.ownerUserId !== senderUserId) {
      return false
    }
    this.deps.pairing.clear(botWid)
    this.deps.onStateChanged?.()
    await this.deps.onOwnerPaired?.(updated.botId, botWid, senderUserId, ownerName)
    return true
  }

  async handleUnclaimedInbound(
    cred: WeComBotCredential,
    transport: WeComTransport,
    kind: 'dm' | 'group',
    chatId: string,
    senderUserId: string,
    rawText: string | null,
    now: number
  ): Promise<void> {
    const { botWid } = cred
    if (kind === 'dm' && rawText !== null && this.deps.pairing.matches(botWid, rawText)) {
      const ok = await this.claimOwner(cred, senderUserId)
      if (ok) {
        await sendMarkdownWeCom(
          transport,
          chatId,
          kind,
          '已绑定为 Orca 主人，现在可以直接发消息给我。'
        )
      } else if (!this.deps.getCredential(botWid)?.ownerUserId) {
        await sendMarkdownWeCom(
          transport,
          chatId,
          kind,
          '绑定失败，请稍后重试或在 Orca 设置页重试连接。'
        )
      }
      return
    }
    const noticeKey = `${botWid}:${chatId}:${kind === 'dm' ? '' : senderUserId}`
    const lastNotice = this.unclaimedNoticeAt.get(noticeKey) ?? -Infinity
    if (now - lastNotice >= 60 * 60_000) {
      this.unclaimedNoticeAt.set(noticeKey, now)
      await sendMarkdownWeCom(
        transport,
        chatId,
        kind,
        '机器人尚未绑定主人，请联系管理员在 Orca 设置页完成配对。'
      )
    }
  }
}
