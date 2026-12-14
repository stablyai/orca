import { describe, expect, it } from 'vitest'
import type { NeedsYouItem } from '../../../../shared/cloud-bots/cloud-bots-conversation-wire'
import { translate as t } from '@/i18n/i18n'
import type { OrcaOrgMember } from '../../../../shared/orca-profiles/orca-profiles'
import { memberNamesById, needsYouTitle } from './cloud-bot-needs-you-title'

function item(patch: Partial<NeedsYouItem>): NeedsYouItem {
  return {
    kind: 'takeover_ended',
    botId: 'cb_0123456789abcdef01234567',
    runId: 'cbr_0123456789abcdef01234567',
    taskKey: 'fix-tests',
    title: 'A teammate handed fix-tests back to the bot, ending your takeover. (server)',
    createdAt: 1,
    actions: [],
    ...patch
  }
}

const MEMBERS: OrcaOrgMember[] = [
  { userId: 'u_carol', email: 'carol@example.com', displayName: 'Carol Diaz', role: 'admin' },
  { userId: 'u_dan', email: 'dan@example.com', displayName: '  ', role: 'member' }
]

describe('needsYouTitle', () => {
  const names = memberNamesById(MEMBERS)

  it('names who handed the takeover back, from the roster, and says whether the work is kept', () => {
    expect(needsYouTitle(item({ byUserId: 'u_carol', keptWork: true }), names, t)).toBe(
      'Carol Diaz handed fix-tests back to the bot, ending your takeover. Anything you hadn’t pushed stays on your old worktree, which the bot never reuses.'
    )
    expect(needsYouTitle(item({ byUserId: 'u_dan', keptWork: false }), names, t)).toBe(
      'dan@example.com handed fix-tests back to the bot before you opened it. Nothing of yours was on the worktree.'
    )
  })

  it('falls back to "A teammate" for someone not on the roster, and keeps every other title', () => {
    expect(needsYouTitle(item({ byUserId: 'u_gone', keptWork: true }), names, t)).toMatch(
      /^A teammate handed fix-tests/
    )
    expect(needsYouTitle(item({ byUserId: null, keptWork: false }), new Map(), t)).toMatch(
      /^A teammate handed/
    )
    // An older connector's item (no byUserId/keptWork), and other kinds: the server's title.
    expect(needsYouTitle(item({}), names, t)).toBe(item({}).title)
    expect(
      needsYouTitle(item({ kind: 'blocker', byUserId: 'u_carol', keptWork: true }), names, t)
    ).toBe(item({}).title)
  })
})
