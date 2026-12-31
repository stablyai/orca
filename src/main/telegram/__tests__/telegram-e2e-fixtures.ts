// What the offline Telegram E2E suite is set up with: its clock, tokens, bots and cloud.
import type * as z from 'zod'
import { BotSchema, type Bot } from '#shared/bot-types'

export const FIXED_NOW_MS = 1_700_000_000_000
export const FIXED_NOW_SEC = Math.floor(FIXED_NOW_MS / 1000)
export const FIXED_ISO = '2026-12-09T00:00:00.000Z'
export const fakeToken = (id: string, tag: string) =>
  [id, `TEST_ONLY_${tag}_${'x'.repeat(22)}`].join(':')

export function makeFakeCloud(baseUrl: string) {
  return {
    call: async <TSchema extends z.ZodType>(
      path: string,
      body: unknown,
      schema: TSchema,
      opts?: { method?: 'GET' | 'POST' }
    ) => {
      const res = await fetch(`${baseUrl}${path}`, {
        method: opts?.method ?? 'POST',
        ...(body !== undefined
          ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
          : {})
      })
      if (!res.ok) {
        return {
          ok: false as const,
          status: res.status,
          error: `http_${res.status}`,
          retryAfterMs: null
        }
      }
      const parsed = schema.safeParse(JSON.parse((await res.text()) || 'null'))
      return parsed.success
        ? { ok: true as const, value: parsed.data }
        : { ok: false as const, status: res.status, error: 'invalid_response', retryAfterMs: null }
    }
  }
}

export function makeBot(id: string, name: string, members: Bot['members'] = []): Bot {
  return BotSchema.parse({
    id,
    name,
    hostId: 'local',
    folder: name.toLowerCase(),
    folderWorkspaceId: `ws-${id}`,
    agent: 'claude',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members,
    slack: null,
    linear: null,
    github: null,
    createdAt: FIXED_NOW_MS,
    updatedAt: FIXED_NOW_MS
  })
}
