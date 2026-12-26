import { expect, it, vi } from 'vitest'
import type { NativeChatMessage } from '../../../../../../../shared/native-chat/native-chat-types'
import {
  appendCommandMarkerCache,
  applyCommandMarkerBoundaries,
  type NativeChatCommandMarkerTranscript
} from './native-chat-command-marker'

const SENT_AT = 1_000_000

function row(
  id: string,
  timestamp: number | null,
  source: NativeChatMessage['source'] = 'transcript'
): NativeChatMessage {
  return { id, role: 'user', blocks: [{ type: 'text', text: id }], timestamp, source }
}

function remote(
  messages: NativeChatMessage[],
  readPhase: NativeChatCommandMarkerTranscript['readPhase'] = 'ready'
): NativeChatCommandMarkerTranscript {
  return { messages, readPhase, remote: true }
}

function clear(sessionId: string, transcript: NativeChatCommandMarkerTranscript) {
  vi.spyOn(Date, 'now').mockReturnValue(SENT_AT)
  return appendCommandMarkerCache(
    { paneKey: 'pane', agent: 'claude', sessionId },
    '/clear',
    transcript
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
  const markers = clear('behind', remote(history))
  // The undelivered launch prompt is stamped by this computer, so it stays bounded by send time.
  expect(visibleIds([...history, row('new', SENT_AT - 59_000), launchPrompt], markers)).toEqual([
    'new'
  ])
})

it('hides history before a remote /clear when the host clock is ahead', () => {
  const history = [row('old', SENT_AT + 59_000)]
  const markers = clear('ahead', remote(history))
  expect(visibleIds([...history, row('new', SENT_AT + 61_000)], markers)).toEqual(['new'])
})

it('keeps a remote /clear boundary when later ones find no transcript', () => {
  const history = [row('old', 1_000)]
  let markers = clear('reload', remote(history))
  const first = markers[0]
  // Enough to drop the first marker from the bounded list.
  while (markers.includes(first)) {
    markers = clear('reload', remote([]))
  }
  expect(visibleIds([...history, row('new', 2_000)], markers)).toEqual(['new'])
})

it('bounds a local /clear by send time, covering rows not read yet', () => {
  const markers = clear('local', { messages: [], readPhase: 'ready', remote: false })
  expect(visibleIds([row('unread', SENT_AT), row('new', SENT_AT + 1)], markers)).toEqual(['new'])
})

it('hides rows a remote read had not delivered when /clear was sent', () => {
  // A revealed pane shows its retained copy while loading; the host may hold newer rows.
  const retained = [row('retained', SENT_AT - 2_000)]
  const settled = [...retained, row('unread', SENT_AT - 1_000), row('new', SENT_AT + 1)]
  expect(visibleIds(settled, clear('first-load', remote([], 'loading')))).toEqual(['new'])
  expect(visibleIds(settled, clear('reveal', remote(retained, 'loading')))).toEqual(['new'])
})

it('hides retained rows from a host clock ahead while the read is loading', () => {
  const retained = [row('retained', SENT_AT + 59_000)]
  const markers = clear('ahead-reveal', remote(retained, 'loading'))
  expect(visibleIds([...retained, row('new', SENT_AT + 61_000)], markers)).toEqual(['new'])
})

it('hides remote history without timestamps, which sets no boundary', () => {
  const history = [row('old', null)]
  const markers = clear('unstamped', remote(history))
  expect(visibleIds([...history, row('new', SENT_AT)], markers)).toEqual(['new'])
})
