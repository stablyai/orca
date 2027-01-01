import { botCopyName } from '@/components/bots/core/bot-agent-copy'
import type { AgentCopySettings } from '#shared/agent-launch/catalog/agent-copies'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { automationPausedBot } from '#shared/automations/automation-paused-bot'
import type { Bot } from '#shared/bot-types'
import { automationAuthorityCatalogKey } from '../hosts/automation-host-catalog-types'
import type { AutomationListRow } from './automation-list-row-identity'

/** Where the list finds a bot's automations: the catalog authority of the host that runs it. */
export type AutomationListBotHost = {
  authorityKey: string
  /** Rows listed before the catalog answers come from this computer, so only its bots claim them. */
  claimsUncataloguedRows: boolean
}

/**
 * The bot's host as the catalog lists it. A bot on this computer is listed under the desktop, or under
 * the server this client reaches it through (a paired web client); a paired server's bot, under that server.
 */
export function automationListBotHost(
  hostId: string,
  desktopAliasEnvironmentId: string | null
): AutomationListBotHost {
  const parsed = parseExecutionHostId(hostId)
  const environmentId =
    parsed?.kind === 'runtime' ? parsed.environmentId : (desktopAliasEnvironmentId ?? null)
  return {
    authorityKey: automationAuthorityCatalogKey(
      environmentId ? { kind: 'runtime', environmentId } : { kind: 'desktop' }
    ),
    // The pre-catalog list is read over this client's own transport, which the alias names.
    claimsUncataloguedRows:
      parsed?.kind !== 'runtime' || environmentId === (desktopAliasEnvironmentId ?? null)
  }
}

export function rowOnBotHost(row: AutomationListRow, host: AutomationListBotHost): boolean {
  return row.catalogRef
    ? automationAuthorityCatalogKey(row.catalogRef.authority) === host.authorityKey
    : host.claimsUncataloguedRows
}

export function automationEditorBots(
  bots: readonly Bot[],
  options: {
    botsEnabled: boolean
    editingBotId: string | undefined
    ownerHostId: ExecutionHostId | undefined
    desktopAliasEnvironmentId: string | null
  }
): readonly Bot[] {
  const { botsEnabled, editingBotId, ownerHostId, desktopAliasEnvironmentId } = options
  if (botsEnabled && ownerHostId === undefined) {
    return bots
  }
  const ownerKey = ownerHostId
    ? automationListBotHost(ownerHostId, desktopAliasEnvironmentId).authorityKey
    : undefined
  return bots.filter((bot) => {
    if (!botsEnabled && bot.id !== editingBotId) {
      return false
    }
    return (
      ownerKey === undefined ||
      automationListBotHost(bot.hostId, desktopAliasEnvironmentId).authorityKey === ownerKey
    )
  })
}

/** Names the paused bot stopping each row; only a bot of the row's own computer does. */
export function withPausedBots(
  rows: readonly AutomationListRow[],
  pausedBots: readonly Bot[],
  desktopAliasEnvironmentId: string | null
): readonly AutomationListRow[] {
  if (pausedBots.length === 0) {
    return rows
  }
  const hosts = pausedBots.map((bot) =>
    automationListBotHost(bot.hostId, desktopAliasEnvironmentId)
  )
  return rows.map((row) => {
    const own = pausedBots.filter((_, index) => rowOnBotHost(row, hosts[index]))
    const pausedBot = automationPausedBot(row.automation, own)?.name
    return pausedBot ? { ...row, pausedBot } : row
  })
}

/** A paired computer can have both the same bot ID and the same copy ID. */
export function withBotCopyNames(
  rows: readonly AutomationListRow[],
  bots: readonly Bot[],
  desktopAliasEnvironmentId: string | null,
  copies: AgentCopySettings['agentCopies']
): readonly AutomationListRow[] {
  if (!copies?.length) {
    return rows
  }
  const host = automationListBotHost(LOCAL_EXECUTION_HOST_ID, desktopAliasEnvironmentId)
  const local = new Map(
    bots.filter((bot) => bot.hostId === LOCAL_EXECUTION_HOST_ID).map((bot) => [bot.id, bot])
  )
  return rows.map((row) => {
    const target = row.automation.bot
    if (!target || target.runsIn !== 'new' || target.agentSetup || !rowOnBotHost(row, host)) {
      return row
    }
    const bot = local.get(target.botId)
    const copyName = bot && botCopyName(bot, copies)
    return copyName ? { ...row, botCopyName: copyName } : row
  })
}
