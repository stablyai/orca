// Perf contracts guarding PR #98585: streaming rebuilds, journalPosition visits, partial-turn lookup, and O(B) boundary reads.
import { describe, expect, it } from 'vitest'
import type { NativeChatMessage as Msg } from '#shared/native-chat/native-chat-types'
import { noteRevisedInPlace } from '#shared/agent-session/view/revised-in-place-lists'
import { createNativeChatStreamedTranscript } from './native-chat-transcript-streamed-slots'
import * as I from './native-chat-transcript-input'
import * as K from '../../messages/disclosure/native-chat-expanded-keys'
import * as F from './__tests__/native-chat-bot-chat-folds-fixture'

const { autoOpener, bounds, build, commitOf, d0, done, drawsId, eq, mk, msg } = F
const { noTurns, partCut, plain, sOf, toolRow, txt, upd } = F
type Bound = I.NativeChatFoldBoundary

describe('bot chat fold stability perf contracts', () => {
  it('does zero structural rebuilds per streamed token across 300, 3,000, and 30,000 rows', () => {
    for (const count of [300, 3_000, 30_000]) {
      const updates = mk(count - 1, (i) => upd(`u-${i + 1}`, i + 1))
      const reply = msg('live-reply', count, { state: 'running', blocks: txt('Hi') })
      const saved = [...updates, reply]
      const cut = { frozenFoldBoundaries: bounds([100, 250]), openingTailSeq: count }
      const pCut = { ...cut, openingTailIndex: 0 }
      const input = { ...d0, messages: saved, turnKeys: noTurns(saved.length), paintedCut: pCut }
      const streamed = createNativeChatStreamedTranscript()
      const init = streamed(input, saved, saved)
      let [rebuilds, prev] = [0, saved]
      for (let t = 1; t <= 50; t += 1) {
        const next = [...updates, { ...reply, blocks: txt(`Hi ${'tok '.repeat(t)}`) }]
        noteRevisedInPlace(next, prev, [saved.length - 1])
        const patched = streamed(input, saved, next)
        rebuilds += Number(patched.foldedTurnOf !== init.foldedTurnOf)
        expect(patched.slots[0]).toBe(init.slots[0])
        prev = next
      }
      eq(rebuilds, 0)
    }
  })

  it('adds zero extra journalPosition visits on ordinary chats and terminal commits across 300, 3,000, and 30,000 rows', () => {
    for (const count of [300, 3_000, 30_000]) {
      let visits = 0
      const track = (r: Msg, pos: Msg['journalPosition']) =>
        Object.defineProperty(r, 'journalPosition', {
          enumerable: true,
          get: () => (++visits, pos)
        })
      const rows = mk(count, (i) => track(plain(`p-${i}`, i + 1), { sequence: i + 1, index: 0 }))
      const cut = { frozenFoldBoundaries: bounds([1, 50, 100]) }
      build(rows, { botChat: false, botAnswers: false, paintedCut: cut })
      eq(visits, 0)
      const loaded = new Set(rows.map((m) => m.id))
      type Cut = ReturnType<typeof I.createPaintedSuffixCut>
      const run = (c: Cut, k: string, ids: ReadonlySet<string>, o: F.CommitArgs) => (
        (visits = 0),
        c.commit(k, ids, o),
        visits
      )
      const termCut = I.createPaintedSuffixCut()
      const termRows = rows.map((m) => track({ ...plain(m.id, 1) }, undefined))
      const termO = commitOf(termRows, { hasJournal: undefined, readCurrent: undefined })
      eq([run(termCut, 't', loaded, termO), run(termCut, 't', loaded, termO)], [0, 0])
      const older = track(plain('p-older', 0), { sequence: 0, index: 0 })
      const withOlder = new Set(['p-older', ...loaded])
      for (const extra of [{}, { readCurrent: false, openingTail: { sequence: count } }]) {
        const posCut = I.createPaintedSuffixCut()
        const c1 = run(posCut, 'p', loaded, commitOf(rows.slice(), extra))
        const c2 = run(posCut, 'p', loaded, commitOf(rows.slice(), extra))
        eq([c1, c2, run(posCut, 'p', withOlder, commitOf([older, ...rows], extra))], [1, 0, 1])
      }
    }
  })

  it('resolves multiple expanded painted partial turns in one pass (<= 1x N) and 0 on toggle', () => {
    for (const count of [300, 3_000, 30_000]) {
      let hits = 0
      const track = (m: Msg, id = m.id) =>
        Object.defineProperty(m, 'id', { enumerable: true, get: () => ((hits += 1), id) })
      const head = [track(autoOpener(1, 'rB', 'B')), track(toolRow('tool-2', 2))]
      const tail = [track(autoOpener(count - 1, 'rA', 'A')), track(toolRow('tool-1', count))]
      const messages = [...head, ...mk(count - 4, (i) => track(plain(`o-${i}`, i + 3))), ...tail]
      const turnKeys = ['B', 'B', ...noTurns(count - 4), 'A', 'A']
      const rawCut = partCut([count], undefined, { 'tool-1': 'tA', 'tool-2': 'tB' })
      const expanded = sOf('tA', 'tB')
      hits = 0
      const cut = I.nativeChatResolvePaintedCut(messages, turnKeys, rawCut)
      const resolveHits = hits
      hits = 0
      expect(I.nativeChatResolvePaintedCut(messages, turnKeys, cut)).toBe(cut)
      const emptyCut = { frozenFoldBoundaries: bounds([count]) }
      const noPart = I.nativeChatResolvePaintedCut(messages, turnKeys, emptyCut)
      eq([resolveHits, hits, noPart?.resolvedPartialTurnKeys], [count, 0, undefined])
      const re = I.nativeChatReanchoredExpanded(expanded, cut)
      const eff = K.reconcileNativeChatExpandedKeys(expanded, re)
      const turnStatuses = done({ A: 2, B: 3 })
      const run = (paintedCut: I.NativeChatPaintedCut | undefined, exp: ReadonlySet<string>) => {
        hits = 0
        const b = build(messages, { turnKeys, turnStatuses, paintedCut, expandedTurnKeys: exp })
        const buildHits = hits
        const q = [b.quietTurnKeys.has('A'), b.quietTurnKeys.has('B')]
        const f = [b.foldedTurnOf('tool-1'), b.foldedTurnOf('tool-2')]
        const d = [drawsId(b.slots, 'tool-1'), drawsId(b.slots, 'tool-2')]
        return { hits: buildHits, state: [...q, ...f, ...d] }
      }
      const r1 = run(cut, eff)
      const r2 = run(cut, K.toggleNativeChatExpandedKey(expanded, 'B', re))
      const r3 = run(rawCut, expanded)
      expect(r2.hits).toBeLessThanOrEqual(r1.hits)
      expect(r3.hits - r1.hits).toBeLessThanOrEqual(count)
      const both = [false, false, undefined, undefined, true, true]
      eq([r1.state, r2.state, r3.state], [both, [false, false, undefined, 'B', true, false], both])
    }
  })

  it('bounds boundary reads to O(B) per structural build and copies 0 prior nodes across B=1, 150, 750', () => {
    for (const count of [300, 3_000, 30_000]) {
      const rows = mk(count, (i) => upd(`u${i}`, i + 1, `d${i}`))
      for (const b of new Set([1, Math.ceil(count / 200), Math.ceil(count / 40)])) {
        const anchor = I.createPaintedSuffixCut()
        let [prevHead, copied]: [Bound | undefined, number] = [undefined, 0]
        for (let i = b - 1; i >= 0; i -= 1) {
          const slice = rows.slice(Math.floor((i * count) / b))
          anchor.commit('k', undefined, commitOf(slice, { turnKeys: [] }))
          const head = anchor.read('k')!.frozenFoldBoundaries!
          copied += Number(Boolean(prevHead && head.next !== prevHead))
          prevHead = head
        }
        const seqs: number[] = []
        for (let n: Bound | null = prevHead!; n !== null; n = n.next) {
          seqs.push(n.seq)
        }
        let reads = 0
        const get: ProxyHandler<Bound>['get'] = (t, p, r) => (
          (reads += Number(p === 'seq' || p === 'next')),
          Reflect.get(t, p, r)
        )
        const wrap = (next: Bound | null, seq: number) => new Proxy({ seq, next }, { get })
        const cut = { frozenFoldBoundaries: seqs.reduceRight<Bound | null>(wrap, null)! }
        const bSlots = build(rows, { paintedCut: cut }).slots.length
        const botReads = reads
        reads = 0
        const ord = build(rows, { paintedCut: cut, botAnswers: false, botChat: false }).slots
        const joins = ord.filter((s) => s.kind === 'message' && s.followsActivity).length
        eq([copied, seqs.length, bSlots, botReads], [0, b, b, b === 1 ? 4 : 6 * b])
        eq([ord.length, joins, reads], [count, count - b, 4 * b])
      }
    }
  })
})
