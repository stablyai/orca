// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { publishBots, readHostBots } from '@/lib/bot-catalog-snapshot'
import { botLarkGroupReplyMode, type Bot } from '#shared/bot-types'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { saveLarkGroupReplyMode } from './LarkGroupReplyModeRow'

const BASE_BOT: Bot = {
  id: 'bot-lark-mode',
  name: 'ModeBot',
  hostId: LOCAL_EXECUTION_HOST_ID,
  folder: 'modebot',
  folderWorkspaceId: 'ws-modebot',
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: false, couldNotFinish: false },
  members: [],
  slack: null,
  linear: null,
  github: null,
  larkApps: [],
  chatSessionId: null,
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_000_000
}

describe('saveLarkGroupReplyMode persistence invariants', () => {
  const originalApi = window.api

  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    publishBots([BASE_BOT], { threadReplies: false, webhooks: false }, LOCAL_EXECUTION_HOST_ID)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    Reflect.set(window, 'api', originalApi)
    publishBots([], { threadReplies: false, webhooks: false }, LOCAL_EXECUTION_HOST_ID)
  })

  it('keeps previous saved mode when both bots.update and bots.list fail, and allows retrying', async () => {
    let failUpdate = true
    Reflect.set(window, 'api', {
      runtime: {
        call: async ({
          method,
          params
        }: {
          method: string
          params?: { updates?: Partial<Bot> }
        }) => {
          if (method === 'bots.update') {
            if (failUpdate) {
              return { ok: false, error: { code: 'INTERNAL', message: 'save failed' } }
            }
            return {
              ok: true,
              result: { bot: { ...BASE_BOT, ...params?.updates } }
            }
          }
          if (method === 'bots.list') {
            return { ok: false, error: { code: 'INTERNAL', message: 'refresh failed' } }
          }
          return { ok: true, result: {} }
        }
      }
    })

    await expect(saveLarkGroupReplyMode(BASE_BOT, 'main_chat')).rejects.toThrow()
    const afterFailure = readHostBots(LOCAL_EXECUTION_HOST_ID).find((b) => b.id === BASE_BOT.id)
    expect(botLarkGroupReplyMode(afterFailure)).toBe('thread')

    // Retry after transient error succeeds even if trailing bots.list still fails.
    failUpdate = false
    await saveLarkGroupReplyMode(afterFailure!, 'main_chat')
    const afterRetry = readHostBots(LOCAL_EXECUTION_HOST_ID).find((b) => b.id === BASE_BOT.id)
    expect(botLarkGroupReplyMode(afterRetry)).toBe('main_chat')
  })

  it('preserves concurrent unrelated edits on save and reflects server-persisted mode on older hosts', async () => {
    let returnPersistedMode: Bot['larkGroupReplyMode'] = 'main_chat'
    Reflect.set(window, 'api', {
      runtime: {
        call: async ({ method }: { method: string }) => {
          if (method === 'bots.update') {
            // Simulate a concurrent unrelated edit while preserving the bot's current larkGroupReplyMode.
            const current =
              readHostBots(LOCAL_EXECUTION_HOST_ID).find((b) => b.id === BASE_BOT.id) ?? BASE_BOT
            publishBots([{ ...current, name: 'RenamedBot' }], undefined, LOCAL_EXECUTION_HOST_ID)
            return {
              ok: true,
              result: {
                bot:
                  returnPersistedMode === undefined
                    ? BASE_BOT
                    : { ...BASE_BOT, larkGroupReplyMode: returnPersistedMode }
              }
            }
          }
          if (method === 'bots.list') {
            return { ok: false, error: { code: 'INTERNAL', message: 'refresh failed' } }
          }
          return { ok: true, result: {} }
        }
      }
    })

    await saveLarkGroupReplyMode(BASE_BOT, 'main_chat')
    const afterSave = readHostBots(LOCAL_EXECUTION_HOST_ID).find((b) => b.id === BASE_BOT.id)
    expect(afterSave?.name).toBe('RenamedBot')
    expect(botLarkGroupReplyMode(afterSave)).toBe('main_chat')

    // Older host that drops unknown field: catalog reflects server's persisted 'thread', not unsaved 'main_chat'.
    returnPersistedMode = undefined
    await saveLarkGroupReplyMode(afterSave!, 'main_chat')
    const afterOlderHost = readHostBots(LOCAL_EXECUTION_HOST_ID).find((b) => b.id === BASE_BOT.id)
    expect(botLarkGroupReplyMode(afterOlderHost)).toBe('thread')
  })
})
