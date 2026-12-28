import { randomUUID } from 'node:crypto'
import type { Bot } from '#shared/bot-types'
import type { LarkOwnerDmSelection, LarkOwnerDmSettings } from '#shared/connector-bot-lark-contract'
import type { LarkAppCredential, LarkAppCredentialPatch } from './lark-credential-store'
import type { LarkOwnerDmChats } from './lark-owner-dm-route'
import { readLarkOwnerDmContainer, larkOwnerDmBindingMatches } from './lark-owner-dm-key'
import { parseLarkConversationExternalId } from './lark-message-text'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'

type SettingsDeps = {
  getApp: (id: string) => LarkAppCredential | undefined
  getBots: () => readonly Bot[]
  chats?: LarkOwnerDmChats
  seam: () => ExternalConversationSeam | null
  update: (
    id: string,
    patch: LarkAppCredentialPatch,
    expected?: (app: LarkAppCredential) => boolean
  ) => Promise<LarkAppCredential | null>
}

export class LarkOwnerDmSettingsController {
  constructor(private readonly deps: SettingsDeps) {}
  routedApp(appId: string, requireOwnerMetadata = false): LarkAppCredential | undefined {
    const app = this.deps.getApp(appId)
    if (!app) {
      return undefined
    }
    const bot = this.deps.getBots().find((entry) => entry.id === app.botId)
    if (!bot) {
      return undefined
    }
    const owner = bot.larkApps?.find(
      (entry) => entry.appId === appId && entry.region === app.region
    )?.ownerOpenId
    if (requireOwnerMetadata || app.ownerDmSelection || app.ownerDmRevision) {
      return owner === app.ownerOpenId ? app : undefined
    }
    return owner !== undefined && owner !== app.ownerOpenId ? undefined : app
  }
  captureCardUpdate = (
    appId: string,
    actorOpenId: string,
    isGroup: boolean,
    wasOwner = false
  ): (() => boolean) => {
    const app = this.deps.getApp(appId)
    if (!app) {
      return () => false
    }
    if (isGroup || (!wasOwner && app.ownerOpenId !== actorOpenId)) {
      return () => true
    }
    return () => {
      const live = this.deps.getApp(appId)
      return Boolean(
        live &&
        live.installationId === app.installationId &&
        live.botId === app.botId &&
        live.region === app.region &&
        live.ownerOpenId === actorOpenId &&
        live.ownerDmBindingId === app.ownerDmBindingId
      )
    }
  }

  conversationAllowed(externalId: string): boolean {
    const parsed = parseLarkConversationExternalId(externalId)
    const key = parsed && readLarkOwnerDmContainer(parsed.containerId)
    if (!key || !parsed) {
      return true
    }
    const app = this.deps.getApp(parsed.appId)
    return (
      larkOwnerDmBindingMatches(key, app) &&
      this.deps
        .getBots()
        .some(
          (bot) =>
            bot.id === app?.botId &&
            bot.larkApps?.some(
              (entry) =>
                entry.appId === app.appId &&
                entry.region === app.region &&
                entry.ownerOpenId === app.ownerOpenId
            )
        )
    )
  }

  private ownerDmTargetAvailable(app: LarkAppCredential, sessionId: string): boolean {
    const link = this.deps.seam()?.linkForSession(sessionId)
    if (!link) {
      return true
    }
    const parsed = link.source === 'lark' && parseLarkConversationExternalId(link.externalId)
    const key = parsed && readLarkOwnerDmContainer(parsed.containerId)
    return Boolean(
      parsed &&
      parsed.appId === app.appId &&
      key &&
      larkOwnerDmBindingMatches(key, app) &&
      link.bot?.botId === app.botId
    )
  }

  async settings(
    botId: string,
    appId: string,
    selection?: LarkOwnerDmSelection
  ): Promise<LarkOwnerDmSettings> {
    const app = this.deps.getApp(appId)
    const bot = this.deps.getBots().find((b) => b.id === botId)
    if (
      !app?.ownerOpenId ||
      !app.installationId ||
      app.botId !== botId ||
      !bot?.larkApps?.some(
        (entry) =>
          entry.appId === appId &&
          entry.region === app.region &&
          entry.ownerOpenId === app.ownerOpenId
      )
    ) {
      throw new Error('owner_dm_pairing_required')
    }
    if (selection && selection.mode !== 'independent') {
      const chat = this.deps.chats?.resolve(botId, selection)
      if (!chat || !this.ownerDmTargetAvailable(app, chat.sessionId)) {
        throw new Error('owner_dm_target_unavailable')
      }
    }
    const saved = selection
      ? await this.deps.update(
          appId,
          {
            ownerDmSelection: selection,
            ownerDmRevision: randomUUID()
          },
          (live) =>
            live.installationId === app.installationId &&
            live.ownerDmBindingId === app.ownerDmBindingId &&
            live.ownerOpenId === app.ownerOpenId &&
            live.botId === botId
        )
      : app
    if (!saved) {
      throw new Error('owner_dm_pairing_required')
    }
    return {
      selection: saved.ownerDmSelection ?? { mode: 'independent' },
      sessions:
        this.deps.chats
          ?.list(botId)
          .filter((chat) => this.ownerDmTargetAvailable(app, chat.sessionId)) ?? []
    }
  }
}
