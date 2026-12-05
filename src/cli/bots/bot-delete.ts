// `orca bot delete`: a read-only preview by default, then the same command with the preview's
// token and the bot's exact name to delete. The home folder and every linked worktree stay unless
// the owner asks for the folder to go; the host's bots.delete keeps git worktrees untouched.
import { readInjectedAgentSessionId } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import type { Bot } from '../../shared/bot-types'
import { parseExecutionHostId } from '../../shared/execution-host/execution-host'
import type { BotChatRow } from '../../shared/bots/bot-chat-row'
import type { BotWorkListResult } from '../../shared/bots/bot-work-list'
import type { RuntimeWorktreePsSummary } from '../../shared/worktree/catalog/runtime-worktree-contracts'
import { getOptionalStringFlag, getRequiredStringFlag } from '../arguments/flags'
import { callerChat } from '../automations/automation-caller-chat'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { WORKTREE_PS_SINCE_READ_LIMIT } from '../workspaces/worktree-ps-recent'
import { readWorktreePsAcrossServers } from '../workspaces/worktree-ps-fleet'
import { callBots, type BotsListResult } from './bot'
import type { BotChatsResult } from './bot-chats-format'
import type { BotItemListView } from './bot-items-format'
import {
  type BotDeletePreview,
  deletePreviewToken,
  describeWorktree,
  formatBotDeletePreview,
  resolveBotSelector
} from './bot-delete-preview'

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

type CallerBot = { kind: 'none' } | { kind: 'bot'; name: string } | { kind: 'unknown' }

async function readCallerBot(client: HandlerContext['client']): Promise<CallerBot> {
  if (!readInjectedAgentSessionId()) {
    return { kind: 'none' }
  }
  try {
    const result = await callBots<{ bot: string }>(client, 'bots.chats', callerChat())
    return { kind: 'bot', name: result.result.bot }
  } catch {
    // A bot's identity it cannot prove is not a reason to skip the self-delete guard.
    return { kind: 'unknown' }
  }
}

async function buildPreview(
  client: HandlerContext['client'],
  bot: Bot,
  deleteHome: boolean,
  homeFlag: '--delete-home' | '--nuke-files'
): Promise<BotDeletePreview> {
  const warnings: string[] = []
  const coverage: BotDeletePreview['coverage'] = {
    chats: false,
    worktrees: false,
    workers: false,
    items: false,
    worktreesComplete: false,
    truncated: false,
    omittedHosts: []
  }
  let chats: BotDeletePreview['impact']['chats'] = null
  try {
    const result = await callBots<BotChatsResult>(client, 'bots.chats', {
      botId: bot.id,
      all: true
    })
    const open = result.result.chats.filter((chat: BotChatRow) => !chat.closed)
    chats = {
      open: open.length,
      closed: result.result.chats.length - open.length,
      openIds: open.map((chat: BotChatRow) => chat.id)
    }
    coverage.chats = true
  } catch (error) {
    warnings.push(`Its chats could not be read: ${errorText(error)}`)
  }

  let rows: RuntimeWorktreePsSummary[] = []
  try {
    const listing = await readWorktreePsAcrossServers(client, {
      limit: WORKTREE_PS_SINCE_READ_LIMIT
    })
    rows = listing.result.worktrees.filter((row) => row.bot === bot.name)
    const omitted = (listing.result.hostScope?.omittedHostIds ?? []).filter(
      (hostId) => parseExecutionHostId(hostId)?.kind === 'runtime'
    )
    coverage.worktrees = true
    coverage.truncated = listing.result.truncated
    coverage.omittedHosts = omitted
    coverage.worktreesComplete = !listing.result.truncated && omitted.length === 0
    if (!coverage.worktreesComplete) {
      warnings.push(
        `The worktree listing is incomplete${listing.result.truncated ? ' (truncated)' : ''}${
          omitted.length > 0 ? ` (unread hosts: ${omitted.join(', ')})` : ''
        }.`
      )
    }
  } catch (error) {
    warnings.push(`Its worktrees could not be read: ${errorText(error)}`)
  }

  let workers: BotDeletePreview['impact']['workers'] = null
  try {
    const result = await callBots<BotWorkListResult>(client, 'bots.work.list', { botId: bot.id })
    const rows = result.result.items
    // A worker whose liveness cannot be read is shown and makes the read incomplete: dropping it
    // would hide it from the preview and from the token that refuses a stale confirmation.
    workers = rows
      .filter(
        (item) =>
          item.state === null ||
          item.state === 'working' ||
          item.idle === true ||
          item.state === 'unverifiable'
      )
      .map((item) => ({
        id: item.id,
        title: item.title,
        state: item.idle ? 'idle' : (item.state ?? 'unknown'),
        workspace: item.workspace
      }))
    coverage.workers = rows.every((item) => item.state !== null && item.state !== 'unverifiable')
    if (!coverage.workers) {
      warnings.push("A worker's state could not be read, so the worker list is incomplete.")
    }
  } catch {
    // Older hosts or a refusal leave workers null; the worktree agents below still show.
  }

  let items: BotDeletePreview['impact']['items'] = null
  try {
    const result = await callBots<BotItemListView>(client, 'bots.items.list', { botId: bot.id })
    items = result.result.items.map((item) => ({
      number: item.number,
      title: item.title,
      status: item.status
    }))
    coverage.items = true
  } catch {
    // Older hosts or a refusal leave items null.
  }

  const homeRow = rows.find((row) => row.botHome)
  const worktrees = rows.filter((row) => !row.botHome).map(describeWorktree)
  const activeWork = worktrees.filter((entry) => entry.agent !== null || entry.terminals > 0)
  const previewToken = deletePreviewToken({
    bot,
    deleteHome,
    worktrees,
    openChatIds: chats?.openIds ?? null,
    workerIds: workers?.map((worker) => worker.id) ?? null,
    itemKeys: items?.map((item) => `${item.number}:${item.status}`) ?? null,
    coverage
  })

  return {
    status: 'preview',
    action: 'delete-bot',
    bot: {
      id: bot.id,
      name: bot.name,
      agent: bot.agent,
      hostId: bot.hostId,
      paused: bot.paused
    },
    impact: {
      homeFolder: {
        folder: bot.folder,
        workspaceId: bot.folderWorkspaceId,
        path: homeRow?.path ?? null,
        deleteHome
      },
      worktrees,
      activeWork,
      workers,
      items,
      chats
    },
    coverage,
    preserves: {
      homeFolder: !deleteHome,
      worktrees: true
    },
    warnings,
    previewToken,
    confirmation: {
      token: previewToken,
      name: bot.name,
      command: `orca bot delete --bot id:${bot.id} --offer${deleteHome ? ` ${homeFlag}` : ''}`
    }
  }
}

export const BOT_DELETE_HANDLERS: Record<string, CommandHandler> = {
  'bot delete': async ({ flags, client, json }) => {
    const selector = getRequiredStringFlag(flags, 'bot')
    const nukeFiles = flags.has('nuke-files')
    const deleteHome = flags.has('delete-home') || nukeFiles
    const homeFlag = nukeFiles ? '--nuke-files' : '--delete-home'
    const confirm = getOptionalStringFlag(flags, 'confirm')
    const confirmName = getOptionalStringFlag(flags, 'confirm-name')
    if (confirm !== undefined || confirmName !== undefined) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Bot deletion is approved on its card by your owner. Run `orca bot delete --offer`; a bot cannot confirm by token.'
      )
    }

    const listing = await callBots<BotsListResult>(client, 'bots.list')
    const bot = resolveBotSelector(listing.result.bots, selector)
    const caller = await readCallerBot(client)
    if (caller.kind === 'bot' && caller.name === bot.name) {
      throw new RuntimeClientError(
        'invalid_argument',
        "A bot can't delete itself. Ask your owner to run this from Orca."
      )
    }
    if (caller.kind === 'unknown') {
      throw new RuntimeClientError(
        'caller_unknown',
        "This run is in a bot's chat but its bot identity could not be read, so it might be proposing its own deletion. Nothing was offered; run it from Orca."
      )
    }

    if (flags.has('offer')) {
      const result = await callBots<{
        offered: boolean
        offerId: string
        fingerprint: string
        message: string
      }>(client, 'bots.deleteOffer', {
        ...callerChat(),
        botId: bot.id,
        ...(deleteHome ? { deleteHome: true } : {})
      })
      printResult(result, json, (value) => value.message)
      return
    }

    const preview = await buildPreview(client, bot, deleteHome, homeFlag)
    printResult({ ...listing, result: preview }, json, formatBotDeletePreview)
  }
}
