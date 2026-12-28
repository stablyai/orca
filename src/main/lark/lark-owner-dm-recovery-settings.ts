import { randomUUID } from 'node:crypto'
import type { Bot } from '#shared/bot-types'
import type { LarkOwnerDmSelection, LarkOwnerDmSettings } from '#shared/connector-bot-lark-contract'
import type { LarkAppCredential, LarkCredentialStore } from './lark-credential-store'
import type { LarkOwnerDmRecovery } from './lark-owner-dm-recovery'
import type { LarkOwnerDmRoutingStore } from './lark-owner-dm-routing-store'

type RecoverySettingsDeps = {
  recovery: LarkOwnerDmRecovery
  credentials: LarkCredentialStore
  routing: LarkOwnerDmRoutingStore
  getBots: () => readonly Bot[]
  getApp: (id: string) => LarkAppCredential | undefined
  normal: (
    botId: string,
    appId: string,
    selection?: LarkOwnerDmSelection
  ) => Promise<LarkOwnerDmSettings>
  serialize: (id: string, work: () => Promise<LarkOwnerDmSettings>) => Promise<LarkOwnerDmSettings>
  discardOwnerReplies: (appId: string, ownerOpenId: string) => Promise<void>
  publish: (app: LarkAppCredential) => void
}

const identity = (app: LarkAppCredential): string =>
  JSON.stringify([
    app.botId,
    app.region,
    app.installationId,
    app.ownerOpenId,
    app.ownerDmBindingId,
    app.ownerDmRevision,
    app.ownerDmSelection,
    app.appSecret
  ])

export class LarkOwnerDmRecoverySettings {
  private readonly challenges = new Map<string, { token: string; identity: string }>()

  constructor(private readonly deps: RecoverySettingsDeps) {}

  private eligible(botId: string, app: LarkAppCredential): boolean {
    const runtime = this.deps.getApp(app.appId)
    return Boolean(
      !this.deps.recovery.ready(app.appId) &&
      runtime &&
      app.installationId &&
      runtime.installationId === app.installationId &&
      runtime.botId === botId &&
      app.botId === botId &&
      runtime.region === app.region &&
      app.ownerOpenId &&
      !app.ownerDmBindingId &&
      this.deps.recovery.cleanupBinding(runtime).ownerOpenId === app.ownerOpenId &&
      this.deps
        .getBots()
        .some(
          (bot) =>
            bot.id === botId &&
            bot.larkApps?.some(
              (entry) =>
                entry.appId === app.appId &&
                entry.region === app.region &&
                entry.ownerOpenId === app.ownerOpenId
            )
        )
    )
  }

  async settings(
    botId: string,
    appId: string,
    selection?: LarkOwnerDmSelection,
    token?: string
  ): Promise<LarkOwnerDmSettings> {
    if (this.deps.recovery.ready(appId)) {
      if (token) {
        throw new Error('owner_dm_recovery_changed')
      }
      return this.deps.normal(botId, appId, selection)
    }
    if (selection) {
      throw new Error('owner_dm_recovery_confirmation_required')
    }
    const app = await this.deps.credentials.getApp(appId)
    if (!app || !this.eligible(botId, app)) {
      throw new Error('owner_dm_recovery_changed')
    }
    if (!token) {
      let challenge = this.challenges.get(appId)
      if (!challenge || challenge.identity !== identity(app)) {
        challenge = { token: randomUUID(), identity: identity(app) }
        this.challenges.set(appId, challenge)
      }
      return {
        selection: { mode: 'independent' },
        sessions: [],
        recovery: { token: challenge.token }
      }
    }
    return this.deps.serialize(appId, async () => {
      const challenge = this.challenges.get(appId)
      if (!challenge || challenge.token !== token || challenge.identity !== identity(app)) {
        throw new Error('owner_dm_recovery_changed')
      }
      const updated = await this.deps.credentials.updateApp(
        appId,
        {
          ownerDmBindingId: randomUUID(),
          ownerDmSelection: { mode: 'independent' },
          ownerDmRevision: randomUUID()
        },
        (live) => challenge.identity === identity(live) && this.eligible(botId, live),
        async () => {
          await this.deps.discardOwnerReplies(appId, app.ownerOpenId!)
          await this.deps.routing.remove(appId)
        }
      )
      if (!updated) {
        throw new Error('owner_dm_recovery_changed')
      }
      this.challenges.delete(appId)
      this.deps.publish(updated)
      await this.deps.routing.save(updated).catch((error) => {
        console.warn('[lark] confirmed independent routing record could not be saved', error)
      })
      return this.deps.normal(botId, appId)
    })
  }
}
