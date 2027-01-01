import { expect } from 'vitest'
import type { NativeChatMessage as Msg } from '#shared/native-chat/native-chat-types'
import { buildNativeChatTranscript } from '../native-chat-transcript-slots'
import type { NativeChatMessageSlot as MsgSlot } from '../native-chat-transcript-slots'
import type * as I from '../native-chat-transcript-input'

type Bound = I.NativeChatFoldBoundary
export type CommitArgs = Parameters<ReturnType<typeof I.createPaintedSuffixCut>['commit']>[2]
export const eq = <T>(a: T, b: T) => expect(a).toEqual(b)
export const mk = <T>(n: number, fn: (i: number) => T) => Array.from({ length: n }, (_, i) => fn(i))
export const [noSet, ok] = [new Set<string>(), 'success' as const]
export const sOf = (...k: string[]) => new Set(k)
export const noTurns = (n: number) => mk(n, () => undefined)
export const bounds = (s: readonly number[]): Bound | undefined =>
  s.reduceRight<Bound | null>((next, seq) => ({ seq, next }), null) ?? undefined
export const txt = (text: string) => [{ type: 'text' as const, text }]
const m0 = { role: 'assistant' as const, blocks: [], source: 'transcript' as const }
export const msg = (id: string, sequence: number, f?: Partial<Msg>): Msg => {
  const journalPosition = { sequence, index: 0 }
  return { ...m0, id, timestamp: sequence * 1000, journalPosition, ...f }
}
export const plain = (id: string, s: number) => msg(id, s, { state: 'completed', blocks: txt('R') })
const a1 = { id: 'a1', name: 'N', enabled: true, nextRunAt: 0, updatedAt: 1, dtstart: 1, rrule: '' }
const wA = { ...a1, workspaceId: 'w' }
const r0 = { trigger: 'scheduled' as const, instructionsLength: 10, automation: wA }
export const autoRun = (runId: string) => ({ runId, ...r0 })
export const autoOpener = (seq: number, runId: string, id = 'A') =>
  msg(id, seq, { role: 'user', blocks: txt('Run'), automationRun: autoRun(runId) })
const fromA = { kind: 'agent' as const, senders: [], orchestration: null }
const u0 = { role: 'system' as const, agentStart: true as const, from: fromA }
export const upd = (id: string, seq: number, d?: string) =>
  msg(id, seq, { ...u0, blocks: txt(`U ${id}`), ...(d ? { agentStartDispatchId: d } : {}) })
export const toolCall = { name: 'Read', input: { path: 'a.ts' }, state: 'completed' as const }
export const toolRow = (id: string, seq: number) =>
  msg(id, seq, { state: 'completed', blocks: [{ type: 'tool-call', callId: id, ...toolCall }] })
const w0 = { startedAt: 1000, thinking: false, verdict: ok }
export const worked = (workedSeconds: number) => ({ ...w0, workedSeconds })
export const done = (o: Record<string, number>) => {
  const completedByTurn = Object.fromEntries(Object.entries(o).map(([k, v]) => [k, worked(v)]))
  return { active: null, completedByTurn }
}
const pDef: Record<string, string> = { 'tool-1': 'tA' }
export const partCut = (s: readonly number[], tail?: number, p = pDef) => {
  const o = tail !== undefined ? { openingTailSeq: tail, openingTailIndex: 0 } : {}
  return { frozenFoldBoundaries: bounds(s), ...o, paintedPartials: new Map(Object.entries(p)) }
}
const c0 = { isVisible: true, readPhase: 'ready', hasDrawnSlots: true, hasJournal: true }
export const commitOf = (structureRows: readonly Msg[], extra?: Partial<CommitArgs>) => {
  const base = { ...c0, readCurrent: true, structureRows, turnKeys: noTurns(structureRows.length) }
  return { ...base, ...extra }
}
const d1 = { liveTurnKey: undefined, receipts: new Map(), turnDiffs: new Map(), botChat: true }
const d2 = { expandedTurnKeys: noSet, isWorking: false, lifecycleWorking: false, botAnswers: true }
export const d0 = { ...d1, ...d2, turnStatuses: done({}) }
export const build = (messages: readonly Msg[], o?: Partial<I.NativeChatTranscriptSlotsInput>) =>
  buildNativeChatTranscript({ ...d0, messages, turnKeys: noTurns(messages.length), ...o })
export const msgSlots = (s: readonly { kind: string }[]) =>
  s.filter((x): x is MsgSlot => x.kind === 'message')
export const drawsId = (s: readonly { kind: string }[], id: string) =>
  msgSlots(s).some((x) => x.message.id === id && x.drawsMessage)
