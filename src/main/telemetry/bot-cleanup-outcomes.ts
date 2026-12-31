// Non-throwing desktop telemetry tracker for scheduled bot workspace cleanup runs.
import type * as S from '#shared/telemetry/schemas/telemetry-bot-outcome-schemas'
import { canEmit, clamp, emit, safe, sumReasons } from './bot-outcomes'

type ClnF = S.BotWorkspaceCleanupFailureReason
type KeepR = S.BotWorkspaceCleanupKeepReason
type RowId = { executionHostId?: string; worktreeId: string }
type Out = { outcome: string; keepCause?: string; keptOnRecheck?: boolean }
export type BotCleanupKeptRow = RowId & { reason?: string; keepCause?: string }
export type BotCleanupResultRow = { ref: RowId; reason: string; outcome: Out }

const stages = new WeakMap<object, ClnF | 'aborted'>()
const K_GRPS = [
  ['bot_storage_unverified', 'bot-storage-unverified'],
  ['bot_work_active', 'bot-work-active'],
  ['bot_workspace_shared', 'bot-workspace-shared'],
  ['git_unknown', 'git-unknown,wsl-stopped'],
  ['git_dirty', 'uncommitted-changes,unsaved-editor-changes,ignored-files,locked-by-git'],
  ['active_session', 'active-workspace,agent-running,terminal-running,terminal-unknown'],
  ['git_unpushed', 'unpushed-commits,open-pr'],
  ['too_recent', 'recently-active,waiting']
] as const
const KEEP_MAP = new Map<string, KeepR>(
  K_GRPS.flatMap(([r, ks]) => ks.split(',').map((k): [string, KeepR] => [k, r]))
)
export const tagCleanupFailure = <T extends object>(o: T, st: ClnF | 'aborted'): T => (
  stages.set(o, st),
  o
)
type BotStore = { getBots: () => readonly unknown[] }
export const hasBotCleanupScope = (s: BotStore, rules: Iterable<string>) =>
  s.getBots().length > 0 && [...rules].some((k) => k.includes(':botWorkspaces:{'))
type R = readonly { reason: string }[]
export function createBotWorkspaceCleanupTracker() {
  return (
    trigger: string,
    only: unknown,
    rems: R,
    res: readonly BotCleanupResultRow[],
    failPass: boolean,
    stop: boolean,
    keptRows: readonly BotCleanupKeptRow[] = [],
    botScope: () => boolean = () => false
  ) => {
    const tr: 'startup' | 'hourly' | null =
      trigger === 'startup' || trigger === 'hourly' ? trigger : null
    if (only || !tr || !canEmit('bot_workspace_cleanup_run')) {
      return
    }
    const rs = new Map<ClnF, number>()
    let [rm, ar, kp, fl, sRem, ab] = [0, 0, 0, 0, 0, 0]
    let keepR: KeepR | 'multiple' | undefined
    const noteK = (cause: string | undefined) => {
      kp += 1
      const m = (cause ? KEEP_MAP.get(cause) : undefined) ?? 'other'
      keepR = keepR === undefined || keepR === m ? m : 'multiple'
    }
    for (const r of keptRows) {
      if (r.reason === 'bot-workspace' || (!r.reason && r.keepCause?.startsWith('bot-'))) {
        noteK(r.keepCause)
      }
    }
    for (const { reason, outcome: o } of res) {
      if (reason !== 'bot-workspace') {
        continue
      }
      const st = stages.get(o)
      if (o.outcome === 'kept') {
        noteK(o.keepCause)
      } else if (o.outcome === 'removed' || o.outcome === 'archived') {
        ;[rm, ar] = o.outcome === 'removed' ? [rm + 1, ar] : [rm, ar + 1]
      } else if (st === 'aborted') {
        ab += 1
        continue
      } else {
        fl += 1
        rs.set(st ?? 'removal_failed', (rs.get(st ?? 'removal_failed') ?? 0) + 1)
      }
      sRem += 1
    }
    const pl = failPass && !stop ? rems.reduce((n, r) => n + +(r.reason === 'bot-workspace'), 0) : 0
    const left = failPass && !stop ? Math.max(0, pl - sRem - ab) : 0
    if (left > 0) {
      fl += left
      rs.set('pass_failed', (rs.get('pass_failed') ?? 0) + left)
    }
    const [d, s] = [rm + ar, rm + ar + kp + fl]
    // Omit no-op and held-only passes; keep every removal, archive, and failure.
    if (!d && !fl && (s > 0 || !failPass || stop || !safe(botScope))) {
      return
    }
    const result: 'failed' | 'partial' | 'success' =
      !s || (fl && !d) ? 'failed' : fl ? 'partial' : 'success'
    const fEx = !s ? { reason: 'pass_failed' as const } : fl ? sumReasons(rs, 'removal_failed') : {}
    const [candidates, removed, archived, kept, failed] = [s, rm, ar, kp, fl].map(clamp)
    const p = { trigger: tr, result, candidates, removed, archived, kept, failed, ...fEx }
    const kEx = keepR ? { keep_reason: keepR } : {}
    emit('bot_workspace_cleanup_run', { ...p, ...kEx })
  }
}
