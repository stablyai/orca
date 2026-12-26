import { describe, expect, it } from 'vitest'
import { makeTestBot } from '../../../../shared/bots/core/bot.test-fixture'
import { botRefKey } from '@/lib/bot-hosts'
import { useFolderRunning as reExportedUseFolderRunning } from './folders/bot-folder-attention'
import { useFolderRunning as originalUseFolderRunning } from './bot-folder-running'
import { botNeedsYouCount } from './bot-needs-you-read'

// #81922 rebase (eb38c219ed1): useFolderRunning was split out to bot-folder-running.ts and
// bot-folder-attention re-exports it. Callers that still import from bot-folder-attention must
// keep working; if a later rebase/rename drops the re-export, this goes red.
describe('#81922 rebase exports: useFolderRunning is still reachable from bot-folder-attention', () => {
  it('re-exports the exact bot-folder-running implementation', () => {
    expect(reExportedUseFolderRunning).toBe(originalUseFolderRunning)
  })
})

describe('#81922 rebase: botNeedsYouCount accepts both BotAskPanes and a bare Set', () => {
  it('counts a live waiting pane from a Map and from a Set alike', () => {
    const bot = makeTestBot({ id: 'pane-bot', name: 'pane-bot', folderWorkspaceId: 'fw-p' })
    const key = botRefKey(bot)
    const fromMap = botNeedsYouCount(bot, new Map([[key, [null]]]))
    const fromSet = botNeedsYouCount(bot, new Set([key]))
    expect(fromMap, 'Map<key, [null]> count').toBeGreaterThan(0)
    expect(fromSet, 'Set([key]) count').toBe(fromMap)
    // counter-case: an unrelated key counts 0
    expect(botNeedsYouCount(bot, new Map([[`${key}-other`, [null]]]))).toBe(0)
    expect(botNeedsYouCount(bot, new Set(['some-other-bot']))).toBe(0)
  })
})
