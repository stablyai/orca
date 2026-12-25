import { randomUUID } from 'node:crypto'
import { botMemberSource } from '../../shared/bot-types'
import {
  DINGTALK_APP_IN_USE,
  type DingTalkCredentials
} from '../../shared/connector-bot-dingtalk-contract'
import type { LocalConnectorConnectHost } from '../connector-cloud/local-connector-host-rpc'
import type { DingTalkApp } from './dingtalk-credential-store'
import type { DingTalkHostDeps, DingTalkHostService } from './dingtalk-host-service'
import { DingTalkHttp } from './dingtalk-http'
import { forgetDingTalkPeople } from './dingtalk-people'
import { DingTalkRegistrationService } from './dingtalk-registration'
import { verifyDingTalkCredentials } from './dingtalk-stream'

type SetupDeps = Omit<DingTalkHostDeps, 'credentialPath'> & { credentialPath?: string }
export type DingTalkConnectHost = LocalConnectorConnectHost<DingTalkHostService, DingTalkApp | null>

export function dingTalkTargetBot(deps: SetupDeps, { botId, clientId }: DingTalkApp) {
  const bots = deps.getBots()
  const bot = bots.find((entry) => entry.id === botId)
  if (
    !bot ||
    (bot.dingtalkApp && bot.dingtalkApp.clientId !== clientId) ||
    bots.some((entry) => entry.id !== botId && entry.dingtalkApp?.clientId === clientId)
  ) {
    throw new Error(DINGTALK_APP_IN_USE)
  }
  return bot
}

export async function unlinkDingTalkBot(deps: SetupDeps, botId: string) {
  const clientId = deps.getBots().find((bot) => bot.id === botId)?.dingtalkApp?.clientId
  if (clientId) {
    await deps.updateBot(botId, (bot) => ({
      dingtalkApp: undefined,
      members: bot.members.filter(
        (member) => !(botMemberSource(member) === 'dingtalk' && member.workspaceId === clientId)
      )
    }))
  }
}

export class DingTalkSetup {
  private readonly lifetime = new AbortController()

  readonly registration: DingTalkRegistrationService

  constructor(private readonly deps: SetupDeps) {
    this.registration = new DingTalkRegistrationService(
      this.lifetime.signal,
      deps.http?.baseUrl ? new DingTalkHttp(deps.http) : undefined
    )
  }

  stop() {
    this.lifetime.abort()
  }

  async connect(
    host: DingTalkConnectHost,
    botId: string,
    credentials: DingTalkCredentials,
    ownerStaffId?: string,
    robotName?: string
  ) {
    await verifyDingTalkCredentials(
      new DingTalkHttp(this.deps.http),
      credentials,
      this.lifetime.signal,
      this.deps.allowLoopback
    )
    const app = { ...credentials, botId, installationId: randomUUID(), ownerStaffId, robotName }
    dingTalkTargetBot(this.deps, app)
    const active = typeof host === 'function' ? await host(app) : host
    await active.link(app)
  }

  async disconnect(host: DingTalkConnectHost, botId: string) {
    if (typeof host === 'function') {
      const bots = this.deps.getBots()
      if (!bots.some((bot) => bot.id === botId && bot.dingtalkApp)) {
        return
      }
      if (bots.some((bot) => bot.id !== botId && bot.dingtalkApp)) {
        if (this.deps.credentialPath) {
          await forgetDingTalkPeople(this.deps.credentialPath, botId)
        }
        return unlinkDingTalkBot(this.deps, botId)
      }
      host = await host(null)
    }
    await host.disconnect(botId)
  }
}
