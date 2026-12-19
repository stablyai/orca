import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { parseWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { sliceAtCodeUnitLimit } from '../../../../shared/text/surrogate-safe-text-slice'
import {
  PLUGIN_BOT_ID_MAX_LENGTH,
  PLUGIN_BOT_NAME_MAX_LENGTH,
  type PluginBotAttribution
} from '../../../../shared/plugins/workers/plugin-host-api-bot'
import type { PluginRuntimeRpc } from './plugin-host-runtime-call'

export type PluginBotDirectory = {
  byId: ReadonlyMap<string, PluginBotAttribution>
  byFolderWorkspaceId: ReadonlyMap<string, PluginBotAttribution>
}

export const EMPTY_PLUGIN_BOT_DIRECTORY: PluginBotDirectory = {
  byId: new Map(),
  byFolderWorkspaceId: new Map()
}

type BotOwnerLike = { botId?: string | null; released?: boolean | null } | null | undefined

const botOwnerSchema = z
  .object({
    botId: z.string().optional(),
    released: z.boolean().optional()
  })
  .nullable()
  .optional()

const botsListAnswer = lazyZodSchema(() =>
  z.object({
    bots: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        folderWorkspaceId: z.string().optional()
      })
    )
  })
)

const folderWorkspaceShowAnswer = lazyZodSchema(() =>
  z.object({
    folderWorkspace: z
      .object({
        executionHostId: z.string().nullable().optional(),
        botOwner: botOwnerSchema
      })
      .nullable()
      .optional()
  })
)

const worktreeShowBotAnswer = lazyZodSchema(() =>
  z.object({
    worktree: z.object({ botOwner: botOwnerSchema }).optional()
  })
)

export function normalizePluginBot(
  bot: PluginBotAttribution | null | undefined
): PluginBotAttribution | null {
  if (!bot || bot.id.length === 0 || bot.id.length > PLUGIN_BOT_ID_MAX_LENGTH) {
    return null
  }
  return {
    id: bot.id,
    name: sliceAtCodeUnitLimit(bot.name, PLUGIN_BOT_NAME_MAX_LENGTH)
  }
}

export async function readPluginBotDirectory(call: PluginRuntimeRpc): Promise<PluginBotDirectory> {
  let raw: unknown
  try {
    raw = await call('bots.list', undefined)
  } catch {
    return EMPTY_PLUGIN_BOT_DIRECTORY
  }
  const parsed = botsListAnswer.safeParse(raw)
  if (!parsed.success) {
    return EMPTY_PLUGIN_BOT_DIRECTORY
  }
  const byId = new Map<string, PluginBotAttribution>()
  const byFolderWorkspaceId = new Map<string, PluginBotAttribution>()
  for (const entry of parsed.data.bots) {
    const normalized = normalizePluginBot({ id: entry.id, name: entry.name })
    if (!normalized) {
      continue
    }
    byId.set(normalized.id, normalized)
    if (entry.folderWorkspaceId) {
      byFolderWorkspaceId.set(entry.folderWorkspaceId, normalized)
    }
  }
  return { byId, byFolderWorkspaceId }
}

export function pluginBotForId(
  dir: PluginBotDirectory,
  botId: string | null | undefined
): PluginBotAttribution | null {
  if (!botId || botId.length > PLUGIN_BOT_ID_MAX_LENGTH) {
    return null
  }
  return dir.byId.get(botId) ?? { id: botId, name: '' }
}

export function pluginBotForWorktree(
  dir: PluginBotDirectory,
  worktree: { botOwner?: BotOwnerLike }
): PluginBotAttribution | null {
  if (!worktree.botOwner || worktree.botOwner.released) {
    return null
  }
  return pluginBotForId(dir, worktree.botOwner.botId)
}

export function pluginBotForFolderWorkspace(
  dir: PluginBotDirectory,
  folder: { id: string; executionHostId?: string | null; botOwner?: BotOwnerLike }
): PluginBotAttribution | null {
  // Only local-host folders match local bot homes; paired remote folders can reuse the same id.
  if (!folder.executionHostId || folder.executionHostId === LOCAL_EXECUTION_HOST_ID) {
    const homeBot = dir.byFolderWorkspaceId.get(folder.id)
    if (homeBot) {
      return homeBot
    }
  }
  return pluginBotForWorktree(dir, folder)
}

function normalizeExecutionHostId(hostId: string | null | undefined): string {
  return hostId && hostId.length > 0 ? hostId : LOCAL_EXECUTION_HOST_ID
}

export async function resolvePluginWorkspaceBot(
  call: PluginRuntimeRpc | null | undefined,
  context: { worktreeId: string; hostId?: string | null; bot?: PluginBotAttribution | null }
): Promise<PluginBotAttribution | null> {
  if (context.bot !== undefined) {
    return normalizePluginBot(context.bot)
  }
  if (!call) {
    return null
  }
  const scope = parseWorkspaceKey(context.worktreeId)
  if (scope?.type === 'folder') {
    let executionHostId: string | null = context.hostId ?? null
    let botOwner: BotOwnerLike
    try {
      const shown = folderWorkspaceShowAnswer.safeParse(
        await call('folderWorkspace.show', { folderWorkspaceId: scope.folderWorkspaceId })
      )
      if (shown.success && shown.data.folderWorkspace) {
        const shownHostId = shown.data.folderWorkspace.executionHostId ?? null
        const hostMatches =
          context.hostId === undefined ||
          context.hostId === null ||
          normalizeExecutionHostId(shownHostId) === normalizeExecutionHostId(context.hostId)
        if (hostMatches) {
          executionHostId = shownHostId
          botOwner = shown.data.folderWorkspace.botOwner
        }
      }
    } catch {
      // Minimal hosts or stubs without folderWorkspace.show fall back to local-host check.
    }
    const isLocal = !executionHostId || executionHostId === LOCAL_EXECUTION_HOST_ID
    if (!isLocal && (!botOwner || botOwner.released || !botOwner.botId)) {
      return null
    }
    const dir = await readPluginBotDirectory(call)
    return pluginBotForFolderWorkspace(dir, {
      id: scope.folderWorkspaceId,
      executionHostId,
      botOwner
    })
  }
  if (context.hostId && context.hostId !== LOCAL_EXECUTION_HOST_ID) {
    return null
  }
  let botOwner: BotOwnerLike
  try {
    const shown = worktreeShowBotAnswer.safeParse(
      await call('worktree.show', { worktree: `id:${context.worktreeId}` })
    )
    if (shown.success) {
      botOwner = shown.data.worktree?.botOwner
    }
  } catch {
    return null
  }
  if (!botOwner || botOwner.released || !botOwner.botId) {
    return null
  }
  const dir = await readPluginBotDirectory(call)
  return pluginBotForId(dir, botOwner.botId)
}
