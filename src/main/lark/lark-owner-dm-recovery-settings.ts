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
  discardOwnerReplies: (app: LarkAppCredential) => Promise<void>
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
                (!app.ownerOpenId || entry.ownerOpenId === app.ownerOpenId)
            )
        )
    )
  }

  async load(raw: LarkAppCredential, current: () => boolean): Promise<LarkAppCredential | null> {
    let stored = await this.deps.recovery.load(raw, this.deps.credentials)
    if (!stored || !current()) {
      return null
    }
    if ((stored.ownerDmBindingId && stored.ownerOpenId) || !raw.ownerOpenId) {
      stored = await this.resume(stored)
    }
    if (!current()) {
      return null
    }
    if (stored.ownerDmBindingId && stored.ownerOpenId) {
      await this.deps.routing.save(stored).catch((error) => {
        console.warn('[lark] routing recovery record unavailable', error)
      })
    }
    return stored
  }

  private paired(app: LarkAppCredential): boolean {
    return this.deps
      .getBots()
      .some(
        (bot) =>
          bot.id === app.botId &&
          bot.larkApps?.some(
            (entry) =>
              entry.appId === app.appId &&
              entry.region === app.region &&
              (!app.ownerOpenId || entry.ownerOpenId === app.ownerOpenId)
          )
      )
  }

  async resume(app: LarkAppCredential): Promise<LarkAppCredential> {
    try {
      if (!(await this.deps.routing.confirmation(app.appId))) {
        return app
      }
    } catch (error) {
      console.warn('[lark] recovery cleanup proof unavailable; retaining current binding', error)
      return app
    }
    const current = await this.deps.credentials.withApp(
      app.appId,
      (live) => identity(live) === identity(app),
      async (live) => {
        if (!this.paired(live)) {
          return this.deps.recovery.hold(live)
        }
        try {
          if (await this.deps.routing.confirmation(live.appId)) {
            await this.deps.discardOwnerReplies(live)
            await this.deps.routing.complete(live, () => this.paired(live))
          }
        } catch (error) {
          console.warn('[lark] committed recovery cleanup will retry', error)
        }
        return live
      }
    )
    if (!current) {
      throw new Error('owner_dm_recovery_changed')
    }
    return current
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
      const patch = {
        ownerDmBindingId: randomUUID(),
        ownerDmSelection: { mode: 'independent' as const },
        ownerDmRevision: randomUUID()
      }
      const updated = await this.deps.credentials.updateApp(
        appId,
        patch,
        (live) => challenge.identity === identity(live) && this.eligible(botId, live),
        () => this.deps.routing.prepare({ ...app, ...patch })
      )
      if (!updated) {
        throw new Error('owner_dm_recovery_changed')
      }
      this.challenges.delete(appId)
      const result = await this.deps.credentials.withApp(
        appId,
        (live) => identity(live) === identity(updated),
        async (live) => {
          const paired = () => this.paired(live)
          if (!paired()) {
            this.deps.recovery.hold(live)
            throw new Error('owner_dm_recovery_changed')
          }
          this.deps.publish(live)
          // The durable binding commits consent; cleanup failure must not turn it into a failed confirmation.
          const settings = await this.deps.normal(botId, appId)
          try {
            await this.deps.discardOwnerReplies(live)
            await this.deps.routing.complete(live, paired)
          } catch (error) {
            console.warn('[lark] committed recovery cleanup will retry', error)
          }
          if (!paired()) {
            try {
              this.deps.publish(this.deps.recovery.hold(live))
            } catch (error) {
              console.warn('[lark] recovery state notification failed', error)
            }
          }
          return settings
        }
      )
      if (!result) {
        throw new Error('owner_dm_recovery_changed')
      }
      return result
    })
  }
}
