// The head track as a state machine: each step is a commit's rows, turn keys and drawn slots,
// written out as data, so every admission case is one that would hold a turn if admitted.
import { expect, it } from 'vitest'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import {
  nativeChatHeadTrackAcceptPage,
  nativeChatHeadTrackSettle,
  nativeChatHeadTrackStart,
  type NativeChatCommittedWindow,
  type NativeChatHeadTrack
} from './native-chat-head-track'
import { NO_TURNS } from './native-chat-held-open-turns'
import type { NativeChatMessageSlot } from './native-chat-transcript-slots'

const row = (id: string, role: NativeChatMessage['role'] = 'assistant'): NativeChatMessage => ({
  id,
  role,
  source: 'transcript',
  timestamp: null,
  blocks: [{ type: 'text', text: id }]
})

type Drawn = 'open' | 'folded'

/** A slot of `rows` in `turnKey`, drawn open or folded, in a turn that folds or not. */
function slot(
  rows: readonly NativeChatMessage[],
  turnKey: string | undefined,
  drawn: Drawn,
  options: { turnFolds?: boolean; notes?: boolean } = {}
): NativeChatMessageSlot {
  const members = rows.length > 1 ? (options.notes ? { itemNotes: rows } : { workRun: rows }) : {}
  return {
    kind: 'message',
    message: rows[0]!,
    turnKey,
    activeTurnIsWorking: false,
    trailingRun: false,
    receipt: undefined,
    status: undefined,
    folded: drawn === 'folded',
    drawsMessage: drawn === 'open',
    turnFolds: options.turnFolds ?? false,
    turnDiff: undefined,
    estimatedHeight: 24,
    ...members
  }
}

type Commit = {
  rows: NativeChatMessage[]
  turnKeys: (string | undefined)[]
  slots: NativeChatMessageSlot[]
  pages: number
  expanded?: ReadonlySet<string>
  generation?: number
}

/** A transcript's head and the window its last commit drew, as the hook keeps them. */
type Track = { head: NativeChatHeadTrack; committed: NativeChatCommittedWindow | null }

const paging = (commit: Commit) => ({
  transcript: 'claude:s',
  generation: commit.generation ?? 0,
  pages: commit.pages,
  expanded: commit.expanded ?? NO_TURNS
})
const build = (commit: Commit): NativeChatCommittedWindow => ({
  messages: commit.rows,
  turnKeys: commit.turnKeys,
  slots: commit.slots,
  expanded: commit.expanded ?? NO_TURNS
})

/** Mounts on the first commit: its pages so far are never judged. */
function mount(commit: Commit): Track {
  return { head: nativeChatHeadTrackStart(paging(commit)), committed: build(commit) }
}

/** One commit: the render's step against the last committed window, then this commit's window. */
function step(track: Track, commit: Commit): Track {
  const current = build(commit)
  return {
    head: nativeChatHeadTrackAcceptPage(
      nativeChatHeadTrackSettle(track.head, paging(commit)),
      paging(commit),
      track.committed,
      current
    ),
    committed: current
  }
}

const prompt = row('prompt', 'user')
const work = [row('c0'), row('c1')]
const answer = row('answer')
const older = row('older')

/** The first window: the run's rows open at its head, in a turn whose prompt is not loaded. */
const windowOpen = (turnKey: string | undefined): Commit => ({
  rows: [...work, answer],
  turnKeys: [turnKey, turnKey, turnKey],
  slots: [slot(work, turnKey, 'open'), slot([answer], turnKey, 'open')],
  pages: 0
})

/** The page that brings the prompt: the turn settles and folds the run. */
const pagedFolding = (pages = 1, rows = [older, prompt, ...work, answer]): Commit => ({
  rows,
  turnKeys: rows.map((message) => (message === older ? 'o' : 'p')),
  slots: [
    slot([older], 'o', 'open'),
    slot([prompt], 'p', 'open', { turnFolds: true }),
    slot(work, 'p', 'folded', { turnFolds: true }),
    slot([answer], 'p', 'open', { turnFolds: true })
  ],
  pages
})

it('holds the turn whose drawn work a page folds, judged by what was drawn, until the reader has it', () => {
  // Rows before the first prompt have no turn key; rows already keyed to the turn count alike.
  for (const key of [undefined, 'p']) {
    const held = step(mount(windowOpen(key)), pagedFolding())
    expect([...held.head.held]).toEqual(['p'])
    const taken = step(held, { ...pagedFolding(), expanded: new Set(['p']) })
    expect(taken.head.held.size).toBe(0)
  }
  // A turn the reader saw folded is never opened, whatever the page settles.
  const seenFolded: Commit = {
    ...windowOpen('p'),
    slots: [slot(work, 'p', 'folded', { turnFolds: true }), slot([answer], 'p', 'open')]
  }
  expect(step(mount(seenFolded), pagedFolding()).head.held.size).toBe(0)
})

it('admits only an applied page that continues the window by row id', () => {
  const head = mount(windowOpen(undefined))
  // The same rows arriving with no applied page (a first load in steps).
  expect(step(head, pagedFolding(0)).head.held.size).toBe(0)
  // A page that merged the window's first row into an earlier row.
  const merged = [older, prompt, row('c-early'), work[1]!, answer]
  expect(step(head, pagedFolding(1, merged)).head.held.size).toBe(0)
  // A page whose rows reorder the window.
  const reordered = [older, prompt, work[1]!, work[0]!, answer]
  expect(step(head, pagedFolding(1, reordered)).head.held.size).toBe(0)
  // A trim or reset in the same commit.
  expect(step(head, { ...pagedFolding(), generation: 1 }).head.held.size).toBe(0)
})

it('releases held turns the reader took over before judging a page in the same commit', () => {
  const held = step(mount(windowOpen(undefined)), pagedFolding())
  // The reader's turns change (here: they folded it again) as another page lands.
  const rows = [row('oldest'), older, prompt, ...work, answer]
  const next = step(held, {
    ...pagedFolding(2, rows),
    slots: [slot([rows[0]!], 'x', 'open'), ...pagedFolding().slots],
    expanded: new Set(['other'])
  })
  expect(next.head.held.size).toBe(0)
})

it('counts every note of a cluster as drawn, so a note still on screen holds nothing', () => {
  const notes = [row('n1'), row('n2')]
  const head = mount({
    rows: notes,
    turnKeys: [undefined, undefined],
    slots: [slot(notes, undefined, 'open', { notes: true })],
    pages: 0
  })
  // The page brings the turn's prompt and an earlier note; the cluster now starts at it and
  // stays drawn while the turn folds its other work.
  const rows = [prompt, row('n0'), ...notes]
  const next = step(head, {
    rows,
    turnKeys: ['p', 'p', 'p', 'p'],
    slots: [
      slot([prompt], 'p', 'open', { turnFolds: true }),
      slot(rows.slice(1), 'p', 'open', { turnFolds: true, notes: true })
    ],
    pages: 1
  })
  expect(next.head.held.size).toBe(0)
})

it('keeps the very head object unless a page, a hold, a release or a new transcript changes it', () => {
  const mounted = mount(windowOpen(undefined))
  // The same inputs again, and a structural-only commit (new rows, turns and slots, no page):
  // the identical head, so the hook stores nothing during render.
  expect(step(mounted, windowOpen(undefined)).head).toBe(mounted.head)
  const grown = windowOpen(undefined)
  const more = { ...grown, rows: [...grown.rows, row('live')], turnKeys: [...grown.turnKeys, 'x'] }
  expect(step(mounted, more).head).toBe(mounted.head)
  // A page that holds a turn: a new head, which then stays put while nothing changes.
  const held = step(mounted, pagedFolding())
  expect(held.head).not.toBe(mounted.head)
  expect([...held.head.held]).toEqual(['p'])
  expect(step(held, pagedFolding()).head).toBe(held.head)
  // Settled before the build, a held turn never feeds another transcript's or generation's build.
  const moved = { ...paging(pagedFolding()), transcript: 'claude:other' }
  expect(nativeChatHeadTrackSettle(held.head, moved).held.size).toBe(0)
  const trimmed = paging({ ...pagedFolding(), generation: 1 })
  expect(nativeChatHeadTrackSettle(held.head, trimmed).held.size).toBe(0)
  // A page that holds nothing still records its count, once.
  const plain = step(mounted, { ...windowOpen(undefined), pages: 1 })
  expect(plain.head).not.toBe(mounted.head)
  expect(step(plain, { ...windowOpen(undefined), pages: 1 }).head).toBe(plain.head)
})

it('keeps a turn the reader folds as the page lands folded', () => {
  // The reader had opened the turn themselves; its work was drawn at the window's head.
  const opened = mount({ ...windowOpen('p'), expanded: new Set(['p']) })
  // In the render the page lands in, they fold it: the page must not open it again.
  expect(step(opened, pagedFolding()).head.held.size).toBe(0)
})
