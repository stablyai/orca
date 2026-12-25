import { dirname, join } from 'node:path'
import type { Bot } from '../../shared/bot-types'
import type { BotHostUpdates } from '../../shared/rpc-contract/bots-params'
import {
  DINGTALK_SETUP_FAILED,
  type DingTalkConnectorState
} from '../../shared/connector-bot-dingtalk-contract'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import { LocalConnectorAdmission } from '../local-connectors/admission'
import {
  createLocalReplyBinding,
  type DiscardableReplyJournal
} from '../local-connectors/disconnect-replies'
import { LocalConnectorPairingCodes } from '../local-connectors/pairing-codes'
import { DingTalkBridge, type DingTalkConversationSeam } from './dingtalk-bridge'
import { DingTalkCredentialStore, type DingTalkApp } from './dingtalk-credential-store'
import { DingTalkDiagnostics } from './dingtalk-diagnostics'
import { DingTalkHttp, type DingTalkHttpOptions } from './dingtalk-http'
import { DingTalkMessageLedger } from './dingtalk-message-ledger'
import { DingTalkOpenApi } from './dingtalk-open-api'
import { DingTalkPeople, forgetDingTalkPeople } from './dingtalk-people'
import { DingTalkReplies } from './dingtalk-replies'
import { routeDingTalkMessage } from './dingtalk-router'
import { dingTalkTargetBot, unlinkDingTalkBot } from './dingtalk-setup'
import { DingTalkStream } from './dingtalk-stream'

export type DingTalkHostDeps = {
  credentialPath: string
  getBots: () => readonly Bot[]
  updateBot: (id: string, edit: (bot: Bot) => BotHostUpdates) => Promise<Bot>
  seam: () => DingTalkConversationSeam | null
  host: () => ExternalConversationHost
  changed: () => void
  journal?: () => DiscardableReplyJournal | null
  http?: DingTalkHttpOptions
  allowLoopback?: boolean
}

type LiveApp = {
  people: DingTalkPeople
  app: DingTalkApp
  connection: DingTalkConnectorState['connection']
  replies: DingTalkReplies
  api: DingTalkOpenApi
  stop: () => void
}

export class DingTalkHostService {
  private readonly store: DingTalkCredentialStore
  private readonly ledger: DingTalkMessageLedger
  private readonly pairing = new LocalConnectorPairingCodes(Date.now, 10 * 60_000)
  private readonly admission = new LocalConnectorAdmission('dingtalk')
  private readonly replyBinding = createLocalReplyBinding('dingtalk', () => this.deps.journal)
  private readonly life = new AbortController()
  private readonly apps = new Map<string, LiveApp>()
  private readonly diagnostics = new DingTalkDiagnostics()
  private readonly http: DingTalkHttp
  private readonly bridge: DingTalkBridge
  private writes = Promise.resolve()

  constructor(private readonly deps: DingTalkHostDeps) {
    this.store = new DingTalkCredentialStore(deps.credentialPath)
    this.ledger = new DingTalkMessageLedger(join(dirname(deps.credentialPath), 'receipts.json'))
    this.http = new DingTalkHttp({
      ...deps.http,
      onFailure: (kind) => this.diagnostics.record(kind)
    })
    this.bridge = new DingTalkBridge(deps.seam, deps.host, (id) => {
      const live = this.apps.get(id)
      return live && this.bot(live.app)
        ? { api: live.api, replies: live.replies, ownerStaffId: live.app.ownerStaffId }
        : undefined
    })
  }

  async start(): Promise<void> {
    const apps = await this.store.list()
    this.life.signal.throwIfAborted()
    for (const app of apps) {
      if (this.bot(app)) {
        await this.startApp(app)
      }
    }
  }

  stop(): void {
    this.life.abort()
    this.bridge.stop()
    this.apps.forEach((live) => live.stop())
    this.apps.clear()
    this.replyBinding.clear()
  }

  state(): DingTalkConnectorState[] {
    return [...this.apps.values()]
      .filter((live) => this.bot(live.app))
      .map(({ app, connection, api, people }) => ({
        ownerName: people.ownerName,
        clientId: app.clientId,
        robotName: app.robotName,
        deliveryRejected: api.deliveryRejected,
        botId: app.botId,
        connection,
        ownerStaffId: app.ownerStaffId,
        pairingCode: app.ownerStaffId ? undefined : this.pairing.ensure(app.clientId)
      }))
  }

  diagnosticsJson(): string {
    return this.diagnostics.export()
  }

  async people(clientId: string, query: string) {
    const live = [...this.apps.values()].find((entry) => entry.app.clientId === clientId)
    if (!live || !this.bot(live.app)) {
      return { people: [] }
    }
    const people = await live.people.list(query.trim(), live.api.directory)
    return {
      people: this.apps.get(live.app.installationId) === live && this.bot(live.app) ? people : []
    }
  }

  reconcileBots(): void {
    this.apps.forEach(({ app }) => {
      if (!this.bot(app)) {
        this.stopApp(app.installationId)
        void this.disconnect(app.botId, false).catch(() =>
          this.diagnostics.record('delivery_failed')
        )
      }
    })
  }

  repliesFilled(): void {
    this.apps.forEach((live) => {
      if (live.connection === 'connected' && this.bot(live.app)) {
        live.replies.wake()
      }
    })
  }

  link(app: DingTalkApp): Promise<void> {
    return this.serial(async () => {
      const { botId } = app
      const bot = dingTalkTargetBot(this.deps, app)
      if (this.apps.has(app.installationId)) {
        return
      }
      const { old, next } = await this.store.put(app)
      try {
        this.life.signal.throwIfAborted()
        if (!bot.dingtalkApp) {
          await this.deps.updateBot(botId, () => ({ dingtalkApp: { clientId: next.clientId } }))
        }
      } catch (error) {
        await this.store.mutate((apps) => {
          const index = apps.findIndex((app) => app.installationId === next.installationId)
          if (index !== -1) {
            apps.splice(index, 1, ...(old ? [old] : []))
          }
        })
        throw error
      }
      if (!this.life.signal.aborted) {
        this.stopApp(next.installationId)
        await this.startApp(next)
      }
    })
  }

  disconnect(botId: string, removeMarker = true): Promise<void> {
    return this.serial(async () => {
      const removed = await this.store.mutate((apps) => {
        const index = apps.findIndex((app) => app.botId === botId)
        return index !== -1 ? apps.splice(index, 1)[0] : undefined
      })
      if (removed) {
        this.stopApp(removed.installationId)
        this.pairing.clear(removed.clientId)
        this.admission.clearAccount(removed.clientId)
        await this.replyBinding.discard(removed.installationId)
      }
      await forgetDingTalkPeople(this.deps.credentialPath, botId)
      if (removeMarker) {
        await unlinkDingTalkBot(this.deps, botId)
      }
    })
  }

  private bot(app: DingTalkApp): Bot | undefined {
    return this.deps
      .getBots()
      .find((bot) => bot.id === app.botId && bot.dingtalkApp?.clientId === app.clientId)
  }

  private stopApp(id: string): void {
    const live = this.apps.get(id)
    this.apps.delete(id)
    live?.stop()
  }

  private async startApp(app: DingTalkApp): Promise<void> {
    const abort = new AbortController()
    const people = new DingTalkPeople(
      this.deps.credentialPath,
      app,
      this.deps.changed,
      abort.signal
    )
    await people.ready
    this.life.signal.throwIfAborted()
    const api = new DingTalkOpenApi(this.http, app, abort.signal, this.deps.changed)
    const id = app.installationId
    const replies = new DingTalkReplies(
      id,
      api,
      this.ledger,
      this.replyBinding.journal,
      this.diagnostics
    )
    const stream = new DingTalkStream({
      http: this.http,
      credentials: { clientId: app.clientId, clientSecret: app.clientSecret },
      diagnostics: this.diagnostics,
      allowLoopback: this.deps.allowLoopback,
      onState: (connection) => {
        live.connection = connection
        if (connection === 'connected') {
          this.bridge.start()
          replies.wake()
        }
        this.deps.changed()
      },
      onMessage: (event) =>
        routeDingTalkMessage({
          event,
          people,
          api,
          ledger: this.ledger,
          pairing: this.pairing,
          admission: this.admission,
          bridge: this.bridge,
          diagnostics: this.diagnostics,
          current: () => {
            const bot = this.bot(live.app)
            return bot && this.apps.get(id) === live ? { bot, app: live.app } : undefined
          },
          bindOwner: (owner) =>
            this.serial(async () => {
              if (this.apps.get(id) !== live || live.app.ownerStaffId) {
                return false
              }
              await this.store.mutate((apps) => {
                const current = apps.find((app) => app.installationId === id)
                if (!current || current.ownerStaffId) {
                  throw new Error(DINGTALK_SETUP_FAILED)
                }
                current.ownerStaffId = owner
              })
              live.app.ownerStaffId = owner
              this.deps.changed()
              return true
            })
        })
    })
    const live: LiveApp = {
      app,
      people,
      api,
      replies,
      connection: 'connecting',
      stop: () => {
        abort.abort()
        replies.stop()
        stream.stop()
      }
    }
    this.apps.set(id, live)
    stream.start()
  }

  private serial<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.writes.then(() => {
      this.life.signal.throwIfAborted()
      return operation()
    })
    this.writes = result.then(
      () => undefined,
      () => undefined
    )
    return result
  }
}
