import { expect, it, vi } from 'vitest'
import type { NativeChatMessage } from '../../../../../../../shared/native-chat/native-chat-types'
import {
  appendCommandMarkerCache,
  applyCommandMarkerBoundaries
} from './native-chat-command-marker'

const SENT_AT = 1_000_000

function row(
  id: string,
  timestamp: number,
  source: NativeChatMessage['source'] = 'transcript'
): NativeChatMessage {
  return { id, role: 'user', blocks: [{ type: 'text', text: id }], timestamp, source }
}

function clear(sessionId: string, remoteTranscript: NativeChatMessage[] | null) {
  vi.spyOn(Date, 'now').mockReturnValue(SENT_AT)
  return appendCommandMarkerCache(
    { paneKey: 'pane', agent: 'claude', sessionId },
    '/clear',
    remoteTranscript
  )
}

function visibleIds(
  messages: NativeChatMessage[],
  markers: ReturnType<typeof appendCommandMarkerCache>
): string[] {
  return applyCommandMarkerBoundaries(messages, markers).map((message) => message.id)
}

it('shows replies after a remote /clear when the host clock is behind', () => {
  const launchPrompt = row('launch', SENT_AT - 1_000, 'scrape')
  const history = [row('old', SENT_AT - 61_000)]
  const markers = clear('behind', history)
  // The undelivered launch prompt is stamped by this computer, so it stays bounded by send time.
  expect(visibleIds([...history, row('new', SENT_AT - 59_000), launchPrompt], markers)).toEqual([
    'new'
  ])
})

it('hides history before a remote /clear when the host clock is ahead', () => {
  const history = [row('old', SENT_AT + 59_000)]
  const markers = clear('ahead', history)
  expect(visibleIds([...history, row('new', SENT_AT + 61_000)], markers)).toEqual(['new'])
})

it('keeps a remote /clear boundary when a later /clear finds no transcript', () => {
  const history = [row('old', 1_000)]
  clear('reload', history)
  const markers = clear('reload', [])
  expect(visibleIds([...history, row('new', 2_000)], markers)).toEqual(['new'])
})

it('bounds a local /clear by send time, covering rows not read yet', () => {
  const markers = clear('local', null)
  expect(visibleIds([row('unread', SENT_AT), row('new', SENT_AT + 1)], markers)).toEqual(['new'])
})
