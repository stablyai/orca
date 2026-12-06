// The shapes, selector and text for `orca bot delete`. The handler lives in bot-delete.ts.
import { createHash } from 'node:crypto'
import type { Bot } from '../../shared/bot-types'
import type { RuntimeWorktreePsSummary } from '../../shared/worktree/catalog/runtime-worktree-contracts'
import { RuntimeClientError } from '../runtime/connection/types'
import { agentStateWords } from '../workspaces/worktree-ps-format'

const PREVIEW_TOKEN_VERSION = 1

/** One linked worktree the bot's deletion leaves alone. */
export type BotDeleteWorktree = {
  id: string
  name: string
  path: string
  branch: string
  /** The latest agent there, as words; null when none was recorded. */
  agent: string | null
  /** Terminals still running there. */
  terminals: number
}

/** The read-only preview `orca bot delete` prints before anything can be deleted. */
export type BotDeletePreview = {
  status: 'preview'
  action: 'delete-bot'
  bot: {
    id: string
    name: string
    agent: string
    hostId: string
    paused: boolean
  }
  impact: {
    homeFolder: {
      folder: string
      workspaceId: string
      path: string | null
      deleteHome: boolean
    }
    /** Every workspace under the bot, its workers' and the ones handed to it. */
    worktrees: BotDeleteWorktree[]
    /** The subset of worktrees with an agent or a live terminal. */
    activeWork: BotDeleteWorktree[]
    /** Its working or idle workers, when this chat may read them; null otherwise. */
    workers: { id: string; title: string; state: string; workspace: string | null }[] | null
    /** Its open items, when readable; null otherwise. */
    items: { number: number; title: string; status: string }[] | null
    /** Null when the host would not list the bot's chats. */
    chats: { open: number; closed: number; openIds: string[] } | null
  }
  /** What the preview could read. Deletion is refused unless every required read succeeded. */
  coverage: {
    chats: boolean
    worktrees: boolean
    workers: boolean
    items: boolean
    /** False when the listing was truncated or a runtime host that could hold rows was omitted. */
    worktreesComplete: boolean
    truncated: boolean
    omittedHosts: string[]
  }
  preserves: {
    homeFolder: boolean
    worktrees: true
  }
  warnings: string[]
  /** Pass with `--confirm`; any record, chat, worktree, worker, item or coverage change makes it stale. */
  previewToken: string
  confirmation: {
    token: string
    name: string
    command: string
  }
}

/** The receipt `orca bot delete --confirm …` prints after the host deleted the bot. */
export type BotDeleteReceipt = {
  status: 'deleted'
  action: 'delete-bot'
  bot: {
    id: string
    name: string
    agent: string
    hostId: string
  }
  deletedAt: string
  registrationsRemoved: string[]
  homeFolder: {
    folder: string
    workspaceId: string
    path: string | null
    kept: boolean
  }
  worktreesPreserved: BotDeleteWorktree[]
  preserves: {
    homeFolder: boolean
    worktrees: true
  }
  warnings: string[]
  previewToken: string
}

/** A bot by exact id, `name:<name>`, or a bare id or name; an id wins over a name. */
export function resolveBotSelector(bots: readonly Bot[], selector: string): Bot {
  const wanted = selector.trim()
  if (wanted.length === 0) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Missing --bot: name a bot by id, id:<uuid> or name:<name>. `orca bot list --json` shows them.'
    )
  }
  const byId = (id: string): Bot | undefined => bots.find((entry) => entry.id === id)
  const byName = (name: string): Bot[] =>
    bots.filter((entry) => entry.name.trim().toLowerCase() === name.trim().toLowerCase())
  if (wanted.startsWith('id:')) {
    const id = wanted.slice('id:'.length).trim()
    const found = id.length > 0 ? byId(id) : undefined
    if (!found) {
      throw new RuntimeClientError(
        'bot_not_found',
        `No bot has id ${id || '(empty)'}. Run \`orca bot list --json\` to see the ids.`
      )
    }
    return found
  }
  if (wanted.startsWith('name:')) {
    return uniqueByName(byName(wanted.slice('name:'.length).trim()), wanted.slice(5).trim())
  }
  return byId(wanted) ?? uniqueByName(byName(wanted), wanted)
}

function uniqueByName(matches: Bot[], name: string): Bot {
  if (matches.length === 1) {
    return matches[0]!
  }
  if (matches.length > 1) {
    throw new RuntimeClientError(
      'ambiguous_bot',
      `More than one bot is named ${JSON.stringify(name)}. Delete by id with --bot id:<uuid>.`
    )
  }
  throw new RuntimeClientError(
    'bot_not_found',
    `No bot named ${JSON.stringify(name)}. Run \`orca bot list --json\` to see the bots.`
  )
}

/** The most recently updated agent there, whether or not it is still addressable. */
function latestAgent(row: RuntimeWorktreePsSummary) {
  return [...row.agents].sort((left, right) => (right.updatedAt ?? 0) - (left.updatedAt ?? 0))[0]
}

export function describeWorktree(row: RuntimeWorktreePsSummary): BotDeleteWorktree {
  const agent = latestAgent(row)
  return {
    id: row.worktreeId,
    name: row.displayName,
    path: row.path,
    branch: row.branch.replace(/^refs\/heads\//, ''),
    agent: agent
      ? `${agentStateWords(agent.state)}${agent.agentType ? ` (${agent.agentType})` : ''}`
      : null,
    terminals: row.liveTerminalCount
  }
}

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(stableValue)
  }
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([, entry]) => entry !== undefined)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, entry]) => [key, stableValue(entry)])
    )
  }
  return value
}

/** The whole record, key-sorted, so any bots.update changes the token. */
export function stableBotRecord(bot: Bot): string {
  return JSON.stringify(stableValue(bot))
}

/** A value as one POSIX shell word; JSON.stringify leaves $ and backticks live. */
export function shellSingleQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`
}

/** A token over the facts a delete should not cross unseen: the bot, its open chats and its worktrees. */
export function deletePreviewToken(input: {
  bot: Bot
  deleteHome: boolean
  worktrees: readonly Pick<BotDeleteWorktree, 'id' | 'branch'>[]
  openChatIds: readonly string[] | null
  workerIds: readonly string[] | null
  itemKeys: readonly string[] | null
  coverage: BotDeletePreview['coverage']
}): string {
  const canonical = {
    version: PREVIEW_TOKEN_VERSION,
    record: stableBotRecord(input.bot),
    deleteHome: input.deleteHome,
    worktrees: [...input.worktrees]
      .map((entry) => ({ id: entry.id, branch: entry.branch }))
      .sort((left, right) => left.id.localeCompare(right.id)),
    openChatIds: input.openChatIds === null ? null : [...input.openChatIds].sort(),
    workerIds: input.workerIds === null ? null : [...input.workerIds].sort(),
    itemKeys: input.itemKeys === null ? null : [...input.itemKeys].sort(),
    coverage: input.coverage
  }
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex').slice(0, 16)
}

export function formatBotDeletePreview(preview: BotDeletePreview): string {
  const { bot, impact } = preview
  const home = impact.homeFolder
  const worktreeLine = (entry: BotDeleteWorktree): string => {
    const activity =
      entry.agent && entry.terminals > 0
        ? `${entry.agent}, ${entry.terminals} terminal(s)`
        : (entry.agent ?? (entry.terminals > 0 ? `${entry.terminals} terminal(s)` : 'idle'))
    return `  ${entry.name}  ${entry.branch}  ${activity}  ${entry.path}`
  }
  return [
    `Delete bot ${bot.name} (${bot.agent})  id: ${bot.id}`,
    '',
    `Home folder: ${home.path ?? `~/.orca/bots/${home.folder}`}  (${home.deleteHome ? 'WILL be deleted' : 'kept'})`,
    `Linked worktrees: ${impact.worktrees.length === 0 ? 'none' : String(impact.worktrees.length)}  (all kept)`,
    ...impact.worktrees.map(worktreeLine),
    ...(impact.chats
      ? [`Chats: ${impact.chats.open} open, ${impact.chats.closed} closed  (closed with the bot)`]
      : ['Chats: could not be read']),
    ...(impact.activeWork.length > 0
      ? [`Active worktrees: ${impact.activeWork.map((entry) => entry.name).join(', ')}`]
      : ['Active worktrees: none']),
    ...(impact.workers === null
      ? ['Workers: could not be read']
      : impact.workers.length === 0
        ? ['Workers: none active']
        : [
            `Workers: ${impact.workers.length}`,
            ...impact.workers.map(
              (worker) => `  ${worker.title}  ${worker.state}  ${worker.workspace ?? ''}`
            )
          ]),
    ...(impact.items === null
      ? ['Open items: could not be read']
      : impact.items.length === 0
        ? ['Open items: none']
        : [
            `Open items: ${impact.items.length}`,
            ...impact.items.map((item) => `  #${item.number}  ${item.status}  ${item.title}`)
          ]),
    ...(preview.coverage.chats &&
    preview.coverage.worktrees &&
    preview.coverage.workers &&
    preview.coverage.items &&
    preview.coverage.worktreesComplete
      ? []
      : ['Impact reads are incomplete; deletion will be refused until they all succeed.']),
    ...preview.warnings.map((warning) => `Warning: ${warning}`),
    '',
    'Nothing has been deleted. Your owner approves on the card with:',
    `  ${preview.confirmation.command}`
  ].join('\n')
}

export function formatBotDeleteReceipt(receipt: BotDeleteReceipt): string {
  const { bot, homeFolder } = receipt
  return [
    `Deleted bot ${bot.name} (${bot.agent})  id: ${bot.id}`,
    `Home folder: ${homeFolder.path ?? `~/.orca/bots/${homeFolder.folder}`}  (${homeFolder.kept ? 'kept' : 'deleted'})`,
    `Worktrees kept: ${receipt.worktreesPreserved.length === 0 ? 'none' : String(receipt.worktreesPreserved.length)}`,
    ...receipt.worktreesPreserved.map((entry) => `  ${entry.name}  ${entry.branch}  ${entry.path}`),
    ...receipt.warnings.map((warning) => `Warning: ${warning}`)
  ].join('\n')
}
