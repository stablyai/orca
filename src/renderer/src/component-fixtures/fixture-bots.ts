import { publishBots } from '@/lib/bot-catalog-snapshot'
import { mascotAvatar, type BotMascotId } from '../../../shared/bot-avatar'
import type { Bot } from '../../../shared/bot-types'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'

/** A listed bot with a mascot, for fixtures that only draw bots. */
export function fixtureBot(
  id: string,
  name: string,
  mascot: BotMascotId,
  fields: Partial<Bot> = {}
): Bot {
  return {
    id,
    name,
    hostId: 'local',
    folder: id,
    folderWorkspaceId: `fw-${id}`,
    agent: 'claude',
    avatar: mascotAvatar(mascot),
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: null,
    createdAt: 1,
    updatedAt: 1,
    ...fields
  }
}

/** `bots.roster`'s answer when a fixture gives purposes (by bot id); absent, it stays unanswered. */
function rosterResult(bots: Bot[], purposes?: Record<string, string>): Record<string, unknown> {
  return purposes
    ? {
        'bots.roster': {
          bots: bots.map((bot) => ({ id: bot.id, specialty: purposes[bot.id] ?? null }))
        }
      }
    : {}
}

/** A fixture's view of the bot RPCs it stubs: more methods to answer, and each call as it arrives. */
export type StubBotCalls = {
  results?: Record<string, unknown>
  record?: (call: { method: string; params?: unknown }) => void
}

// The bot reads a mounted bot list makes, answered without a runtime: these bots, no groups, nothing new.
// `purposes`, by bot id, is what each bot is for, as its SOUL.md says.
export function stubBots(
  bots: Bot[],
  purposes?: Record<string, string>,
  calls: StubBotCalls = {}
): void {
  publishBots(bots)
  const results: Record<string, unknown> = {
    ...rosterResult(bots, purposes),
    'bots.list': { bots },
    'bots.groups.list': { groups: [] },
    'bots.upNext.unseen': { unseen: {} },
    'bots.chatTree': { chats: [], workspaceChats: {} },
    ...calls.results
  }
  const runtime: unknown = window.api.runtime
  Reflect.set(window.api, 'runtime', {
    ...(typeof runtime === 'object' ? runtime : {}),
    call: async ({ method, params }: { method: string; params?: unknown }) => {
      calls.record?.({ method, params })
      return method in results
        ? { ok: true, result: results[method] }
        : { ok: false, error: { code: 'runtime_error', message: method } }
    }
  })
}

/**
 * Paired servers' bot reads, answered without a runtime: each server lists its bots, and every
 * server is as new as this app. A server left out of `byServer` answers as unreachable. `souls`,
 * by bot id, is each server bot's SOUL.md as its own server reads it; `purposes` as in `stubBots`.
 */
export function stubServerBots(
  byServer: Record<string, Bot[]>,
  souls: Record<string, string> = {},
  purposes?: Record<string, string>
): void {
  const environments: unknown = window.api.runtimeEnvironments
  Reflect.set(window.api, 'runtimeEnvironments', {
    ...(typeof environments === 'object' ? environments : {}),
    call: async ({
      selector,
      method,
      params
    }: {
      selector: string
      method: string
      params?: { worktree?: string; relativePath?: string }
    }) => {
      const bots = byServer[selector]
      if (!bots) {
        return { ok: false, error: { code: 'runtime_unavailable', message: selector } }
      }
      const soulOf = bots.find(
        (bot) => souls[bot.id] && params?.worktree?.endsWith(bot.folderWorkspaceId)
      )
      if (method === 'files.read' && params?.relativePath === 'SOUL.md' && soulOf) {
        return { ok: true, result: { content: souls[soulOf.id], isBinary: false } }
      }
      const results: Record<string, unknown> = {
        ...rosterResult(bots, purposes),
        'status.get': createCompatibleRuntimeStatusResponse(selector).result,
        'bots.list': { bots },
        'bots.groups.list': { groups: [] },
        'bots.upNext.unseen': { unseen: {} },
        'bots.chatTree': { chats: [], workspaceChats: {} }
      }
      return method in results
        ? { ok: true, result: results[method] }
        : { ok: false, error: { code: 'runtime_error', message: method } }
    }
  })
}
