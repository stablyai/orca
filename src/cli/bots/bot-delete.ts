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
  type BotDeleteReceipt,
  deletePreviewToken,
  describeWorktree,
  formatBotDeletePreview,
  formatBotDeleteReceipt,
  resolveBotSelector,
  shellSingleQuote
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
    workers = result.result.items
      .filter((item) => item.state === 'working' || item.idle === true)
      .map((item) => ({
        id: item.id,
        title: item.title,
        state: item.idle ? 'idle' : (item.state ?? 'unknown'),
        workspace: item.workspace
      }))
    coverage.workers = true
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
      command: `orca bot delete --bot id:${bot.id} --confirm ${previewToken} --confirm-name ${shellSingleQuote(bot.name)}${deleteHome ? ` ${homeFlag}` : ''}`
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
    if (confirm === undefined && confirmName !== undefined) {
      throw new RuntimeClientError(
        'invalid_argument',
        '--confirm-name goes with --confirm <token>; run the preview first.'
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
    const preview = await buildPreview(client, bot, deleteHome, homeFlag)

    if (confirm === undefined) {
      printResult({ ...listing, result: preview }, json, formatBotDeletePreview)
      return
    }
    if (caller.kind === 'unknown') {
      throw new RuntimeClientError(
        'caller_unknown',
        "This run is in a bot's chat but its bot identity could not be read, so it might be deleting itself. Nothing was deleted; run it from Orca."
      )
    }

    const typedName = confirmName ?? getRequiredStringFlag(flags, 'confirm-name')
    if (typedName !== bot.name) {
      throw new RuntimeClientError(
        'confirmation_mismatch',
        `--confirm-name must be the bot's exact name, ${JSON.stringify(bot.name)}. Nothing was deleted.`
      )
    }
    const missing = [
      !preview.coverage.chats ? 'chats' : null,
      !preview.coverage.worktrees ? 'worktrees' : null,
      !preview.coverage.workers ? 'workers' : null,
      !preview.coverage.items ? 'open items' : null
    ].filter((entry): entry is string => entry !== null)
    if (missing.length > 0 || !preview.coverage.worktreesComplete) {
      throw new RuntimeClientError(
        'incomplete_impact',
        `The preview could not read ${missing.length > 0 ? missing.join(', ') : 'the complete worktree list'}. Nothing was deleted; run \`orca bot delete\` again when those reads succeed.`,
        {
          missing,
          truncated: preview.coverage.truncated,
          omittedHosts: preview.coverage.omittedHosts
        }
      )
    }
    if (confirm !== preview.previewToken) {
      throw new RuntimeClientError(
        'stale_preview',
        'The bot, its open chats, its worktrees or the --nuke-files/--delete-home choice changed since the preview. Nothing was deleted; run `orca bot delete` again and confirm the new token.',
        {
          previewToken: preview.previewToken,
          confirmation: preview.confirmation
        }
      )
    }

    const deleted = await callBots<{ deleted: boolean }>(client, 'bots.delete', {
      ...callerChat(),
      botId: bot.id,
      ...(deleteHome ? { deleteFolder: true } : {})
    })
    if (!deleted.result.deleted) {
      throw new RuntimeClientError(
        'bot_not_found',
        `The host did not delete ${JSON.stringify(bot.name)}; it may already be gone.`
      )
    }
    const receipt: BotDeleteReceipt = {
      status: 'deleted',
      action: 'delete-bot',
      bot: {
        id: bot.id,
        name: bot.name,
        agent: bot.agent,
        hostId: bot.hostId
      },
      deletedAt: new Date().toISOString(),
      registrationsRemoved: ['bot', 'home-folder-workspace'],
      homeFolder: {
        folder: bot.folder,
        workspaceId: bot.folderWorkspaceId,
        path: preview.impact.homeFolder.path,
        kept: !deleteHome
      },
      worktreesPreserved: preview.impact.worktrees,
      preserves: {
        homeFolder: !deleteHome,
        worktrees: true
      },
      warnings: preview.warnings,
      previewToken: preview.previewToken
    }
    printResult({ ...deleted, result: receipt }, json, formatBotDeleteReceipt)
  }
}
