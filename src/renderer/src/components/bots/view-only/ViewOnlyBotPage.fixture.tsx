// The page a view-only person opens: what it always shows, what the owner may add, and why it can't load.
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { mascotAvatar } from '#shared/bot-avatar'
import type { BotSharePage } from '#shared/bots/sharing/bot-share-page'
import type { SharedBotHostView } from '#shared/bots/shared-with-me/shared-bot-hosts'
import { viewOnlyBotRow } from '@/lib/shared-bot-placeholder'
import type { BotSharePageTrouble } from './use-bot-share-page'
import { ViewOnlyBotPageView } from './ViewOnlyBotPage'

const VIEW: SharedBotHostView = {
  environmentId: 'shared-bot-release',
  shareId: 'release',
  botId: 'release-helper',
  botName: 'Release helper',
  ownerName: 'Jinwoo Hong',
  agentCard: { mascot: 'H1' },
  link: 'live',
  holds: false,
  held: []
}

const ALWAYS: BotSharePage = {
  name: 'Release helper',
  avatar: mascotAvatar('H1'),
  purpose:
    'Keeps the weekly release on track: collects what shipped, and asks before anything goes out.',
  ownerName: 'Jinwoo Hong',
  paused: false,
  counts: { working: 2, waiting: 1, needs_you: 1, done: 14 }
}

const EVERYTHING: BotSharePage = {
  ...ALWAYS,
  itemTitles: [
    { title: 'Draft the 4.2 release notes', status: 'working' },
    { title: 'Check the installer on Windows', status: 'working' },
    { title: 'Wait for the signing certificate', status: 'waiting' },
    { title: 'Pick the release date', status: 'needs_you' }
  ],
  automations: ['Monday release summary', 'Nightly build check'],
  access: {
    services: ['slack', 'github', 'linear'],
    permissionMode: 'ask',
    whoCanAsk: ['Alice Chen', 'Bo Park']
  }
}

function at(page: BotSharePage | null, trouble: BotSharePageTrouble = null, width = 900) {
  return defineFixture({
    width,
    render: () => (
      <div className="flex h-[640px] flex-col bg-background">
        <ViewOnlyBotPageView
          bot={viewOnlyBotRow(VIEW, null)}
          sharedBy={trouble === 'removed' ? null : VIEW.ownerName}
          page={page}
          trouble={trouble}
          reading={page === null && trouble === null}
          refresh={() => {}}
        />
      </div>
    )
  })
}

/** Nothing added: name, purpose, owner and counts. */
export const defaults = at(ALWAYS)
/** All three parts on. */
export const everything = at(EVERYTHING)
/** The same in a narrow window. */
export const narrow = at(EVERYTHING, null, 420)
/** Paused, with nothing to do and nothing to list. */
export const empty = at({
  ...ALWAYS,
  purpose: null,
  paused: true,
  counts: { working: 0, waiting: 0, needs_you: 0, done: 0 },
  itemTitles: [],
  automations: [],
  access: { services: [], whoCanAsk: [] }
})
export const loading = at(null)
/** Never read since the owner's computer went away. */
export const ownerOffline = at(null, 'offline')
/** Read before it went away: the last page stays under the note. */
export const ownerOfflineStale = at(EVERYTHING, 'offline')
export const failed = at(null, 'failed')
/** Taken back while open: what was read before is gone too. */
export const removed = at(EVERYTHING, 'removed')
