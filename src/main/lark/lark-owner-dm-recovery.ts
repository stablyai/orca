import type { Bot } from '#shared/bot-types'
import type { LarkAppCredential, LarkCredentialStore } from './lark-credential-store'
import type { LarkOwnerDmRoutingStore } from './lark-owner-dm-routing-store'
import type { LarkRoutedMessage } from './lark-router-types'

export class LarkOwnerDmRecovery {
  private readonly pending = new Map<string, LarkAppCredential>()

  constructor(
    private readonly routing: LarkOwnerDmRoutingStore,
    private readonly getBots?: () => readonly Bot[]
  ) {}

  private paired(app: LarkAppCredential): boolean {
    return (
      !this.getBots ||
      this.getBots().some(
        (bot) =>
          bot.id === app.botId &&
          bot.larkApps?.some(
            (entry) =>
              entry.appId === app.appId &&
              entry.region === app.region &&
              entry.ownerOpenId === app.ownerOpenId
          )
      )
    )
  }

  ready = (appId: string): boolean => !this.pending.has(appId)

  cleanupBinding(app: LarkAppCredential): LarkAppCredential {
    const pending = this.pending.get(app.appId)
    return pending
      ? { ...app, ownerOpenId: pending.ownerOpenId, ownerDmBindingId: pending.ownerDmBindingId }
      : app
  }

  runtime(app: LarkAppCredential): LarkAppCredential {
    const held = this.pending.get(app.appId)
    if (
      app.ownerOpenId &&
      app.ownerDmBindingId &&
      held?.ownerDmBindingId === app.ownerDmBindingId &&
      !this.paired(app)
    ) {
      return this.hold(app)
    }
    if (!app.ownerOpenId || app.ownerDmBindingId) {
      this.pending.delete(app.appId)
    }
    return this.ready(app.appId)
      ? app
      : {
          ...app,
          ownerOpenId: undefined,
          ownerDmBindingId: undefined,
          ownerDmSelection: undefined,
          ownerDmRevision: undefined
        }
  }

  hold(app: LarkAppCredential): LarkAppCredential {
    if (app.ownerOpenId) {
      this.pending.set(app.appId, { ...app })
    }
    return {
      ...app,
      ownerOpenId: undefined,
      ownerDmBindingId: undefined,
      ownerDmSelection: undefined,
      ownerDmRevision: undefined
    }
  }

  validate(routed: LarkRoutedMessage): void {
    if (
      !routed.isGroup &&
      !routed.event.threadId &&
      this.pending.get(routed.app.appId)?.ownerOpenId === routed.event.senderOpenId
    ) {
      throw new Error('owner_dm_target_unavailable')
    }
  }

  async load(
    raw: LarkAppCredential,
    credentials: LarkCredentialStore
  ): Promise<LarkAppCredential | null> {
    try {
      const recovered = await this.routing.restore(raw)
      const stored =
        recovered === raw
          ? raw
          : await credentials.updateApp(
              raw.appId,
              {
                ownerDmBindingId: recovered.ownerDmBindingId,
                ownerDmSelection: recovered.ownerDmSelection,
                ownerDmRevision: recovered.ownerDmRevision
              },
              (entry) =>
                entry.ownerDmBindingId === undefined &&
                entry.installationId === raw.installationId &&
                entry.ownerOpenId === raw.ownerOpenId &&
                entry.botId === raw.botId &&
                entry.region === raw.region
            )
      if (!stored) {
        return null
      }
      if (!stored.ownerOpenId || stored.ownerDmBindingId) {
        this.pending.delete(raw.appId)
        return stored
      }
    } catch (error) {
      console.warn(
        '[lark] owner routing recovery unavailable; ordinary connection remains enabled',
        error
      )
      const current = await credentials.getApp(raw.appId)
      if (
        !current ||
        current.installationId !== raw.installationId ||
        current.botId !== raw.botId ||
        current.region !== raw.region ||
        current.appSecret !== raw.appSecret ||
        current.ownerOpenId !== raw.ownerOpenId ||
        current.ownerDmBindingId !== raw.ownerDmBindingId
      ) {
        return null
      }
    }
    return this.hold(raw)
  }
}
