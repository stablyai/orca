import { runProcess } from '@orca/process-host'
import { lstat, readdir, readFile } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import type {
  WorkspaceCleanupCodexReconciliationReason as Reason,
  WorkspaceCleanupCodexReconciliationSummary as Summary
} from '../../../../shared/workspace-cleanup/workspace-cleanup-run'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { normalizeRuntimePathForComparison as norm } from '../../../../shared/file-access/cross-platform-path'
import { errorMessage } from '../../../../shared/errors/error-message'
import { resolveCodexCommandForDelete } from '../../../codex-cli/command'
import {
  isWindowsOnlyAgentCommand,
  WINDOWS_ONLY_AGENT_CLI_DIR
} from '../../../codex-cli/windows-only-agent-cli'
import type { CodexStateThreadDescendant } from '../../../foreign-sqlite-readers/foreign-sqlite-reader-protocol'
import { codexPhysicalRolloutId } from '../../../native-chat/transcript-history/codex/codex-rollout-history-source'
import {
  hasCodexSqliteHomeConfig,
  readCodexConfiguredSqliteHome
} from '../../configuration/toml/config-toml-shared-sqlite-home'
import { codexRolloutThreadId } from './codex-rollout-names'
import type { NameState } from './codex-rollout-name-states'
import {
  isPathSafeOutsideProtectedRoots,
  safeRealpathOutsideWsl,
  type ProtectedRoot
} from './codex-rollout-protected-roots'
import type { RolloutUnlinkBlock } from './codex-rollout-unlink-guard'
import type { RolloutTarget } from './codex-rollout-workspace-references'

const STATE_DB = /^state_(\d+)\.sqlite$/
const CLI_UNSUPPORTED =
  /unrecognized subcommand|unknown (?:sub)?command|invalid subcommand|no such command|unexpected argument ['"]?(?:--no-daemon|delete|--force)['"]?|Usage:\s+codex\s+\[OPTIONS\]\s+\[PROMPT\]/i
const CLI_UNAVAILABLE =
  /\bENOENT\b|not recognized as an internal or external command|command not found|spawn\b.*\bno such file or directory/i

export type RolloutDeleteTotals = {
  deleted: number
  failed: number
  freedBytes: number
  codexReconciliation?: Summary
}
export type CodexDeleteSupportProbe =
  | 'supported'
  | 'cli-unsupported'
  | 'cli-unavailable'
  | 'probe-failed'
export type HomeStateDbStatus =
  | { kind: 'absent' }
  | { kind: 'present'; sqliteKey: string; dbDir: string; stateDbPath: string; isStore: boolean }
  | { kind: 'unreadable'; error: string }
export type DbGroup = {
  sqliteKey: string
  dbDir: string
  stateDbPath: string
  homes: { homePath: string; isStore: boolean }[]
  entries: NameState[]
}
export type TrackedChildFile = { path: string; size: number; content: string; nlink: bigint }

export const classifyCodexReconciliationCliFailure = (err: string): Reason =>
  /timed out/i.test(err)
    ? 'cli-timeout'
    : CLI_UNSUPPORTED.test(err)
      ? 'cli-unsupported'
      : CLI_UNAVAILABLE.test(err) || err.includes(WINDOWS_ONLY_AGENT_CLI_DIR)
        ? 'cli-unavailable'
        : 'cli-failed'

export function mergeCodexReconciliationSummaries(a?: Summary, b?: Summary): Summary | undefined {
  if (!b) {
    return a
  }
  const reasons: Partial<Record<Reason, number>> = { ...a?.reasons }
  for (const r of [
    'cli-unavailable',
    'cli-unsupported',
    'cli-failed',
    'cli-timeout',
    'state-db-unreadable',
    'invalid-thread-id'
  ] as const) {
    const n = b.reasons[r]
    if (n) {
      reasons[r] = (reasons[r] ?? 0) + n
    }
  }
  return { skipped: (a?.skipped ?? 0) + b.skipped, failed: (a?.failed ?? 0) + b.failed, reasons }
}

export const recordCodexReconciliationIssue = (
  cur: Summary | undefined,
  kind: 'skipped' | 'failed',
  reason: Reason
): Summary =>
  mergeCodexReconciliationSummaries(cur, {
    skipped: Number(kind === 'skipped'),
    failed: Number(kind === 'failed'),
    reasons: { [reason]: 1 }
  })!

export async function probeCodexDeleteSupport(
  signal?: AbortSignal
): Promise<CodexDeleteSupportProbe> {
  signal?.throwIfAborted()
  const program = await resolveCodexCommandForDelete()
  signal?.throwIfAborted()
  if (isWindowsOnlyAgentCommand(program)) {
    return 'cli-unavailable'
  }
  const res = await runProcess(
    {
      program,
      args: ['--no-daemon', 'delete', '--help'],
      env: process.env,
      timeoutMs: 10_000,
      maxOutputBytes: 65536,
      signal
    },
    'tail'
  ).catch((e: unknown) => {
    signal?.throwIfAborted()
    return { code: null, stdout: '', stderr: errorMessage(e), timedOut: false }
  })
  signal?.throwIfAborted()
  const out = `${res.stdout}\n${res.stderr}`.trim()
  return res.timedOut
    ? 'probe-failed'
    : res.code === 0 && /Usage:\s+codex\s+delete\b/i.test(out) && /--force\b/.test(out)
      ? 'supported'
      : (res.code === 0 && /Usage:\s+codex\b/i.test(out)) || CLI_UNSUPPORTED.test(out)
        ? 'cli-unsupported'
        : CLI_UNAVAILABLE.test(out)
          ? 'cli-unavailable'
          : 'probe-failed'
}

export async function readHomeStateDbStatus(homePath: string): Promise<HomeStateDbStatus> {
  const bad = (error: string): HomeStateDbStatus => ({ kind: 'unreadable', error })
  const homeRes = await safeRealpathOutsideWsl(homePath)
  if (homeRes.kind !== 'ok') {
    return homeRes.kind === 'absent'
      ? { kind: 'absent' }
      : bad('WSL or unreadable Codex home skipped.')
  }
  const cfgRes = await safeRealpathOutsideWsl(join(homeRes.realPath, 'config.toml'))
  if (cfgRes.kind === 'blocked') {
    return bad('WSL or unreadable config.toml skipped.')
  }
  const cfg =
    cfgRes.kind === 'absent'
      ? ''
      : await readFile(cfgRes.realPath, 'utf8').catch((e: unknown) =>
          isDefinitiveAbsence(e) ? '' : e
        )
  if (typeof cfg !== 'string') {
    return bad(errorMessage(cfg))
  }
  const cfgHome = readCodexConfiguredSqliteHome(cfg)
  if (!cfgHome && hasCodexSqliteHomeConfig(cfg)) {
    return bad('Unparsable sqlite_home in config.toml.')
  }
  const envHome = !cfgHome ? process.env.CODEX_SQLITE_HOME?.trim() : undefined
  if (envHome && !isAbsolute(envHome)) {
    return bad('Relative CODEX_SQLITE_HOME cannot be resolved safely.')
  }
  const dbDir = cfgHome
    ? resolve(homeRes.realPath, cfgHome)
    : envHome
      ? resolve(envHome)
      : homeRes.realPath
  const dbRes = await safeRealpathOutsideWsl(dbDir)
  if (dbRes.kind !== 'ok') {
    return dbRes.kind === 'absent'
      ? { kind: 'absent' }
      : bad('WSL or unreadable sqlite_home skipped.')
  }
  const files = await readdir(dbRes.realPath).catch((e: unknown) =>
    isDefinitiveAbsence(e) ? null : e
  )
  if (!Array.isArray(files)) {
    return files === null ? { kind: 'absent' } : bad(errorMessage(files))
  }
  const newest = files.reduce<{ v: number; name: string } | null>((best, name) => {
    const m = STATE_DB.exec(name)
    return m && (!best || Number(m[1]) > best.v) ? { v: Number(m[1]), name } : best
  }, null)
  if (!newest) {
    return { kind: 'absent' }
  }
  const dbFileRes = await safeRealpathOutsideWsl(join(dbRes.realPath, newest.name))
  if (dbFileRes.kind !== 'ok') {
    return dbFileRes.kind === 'absent'
      ? { kind: 'absent' }
      : bad('WSL or unreadable state database skipped.')
  }
  const sqliteKey = norm(dbRes.realPath)
  return {
    kind: 'present',
    sqliteKey,
    dbDir: dbRes.realPath,
    stateDbPath: dbFileRes.realPath,
    isStore: sqliteKey === norm(homeRes.realPath)
  }
}

export const rolloutPathWithZstTwin = (filePath: string): [string, string] => [
  filePath,
  filePath.endsWith('.zst') ? filePath.slice(0, -4) : `${filePath}.zst`
]

export type GroupInspectOutcome =
  | { kind: 'ok'; tracked: TrackedChildFile[]; children: [string, string][] }
  | { kind: 'blocked'; block: 'protected' | 'spawnedChild' | RolloutUnlinkBlock }
  | { kind: 'unreadable'; error: string }

/** Vets spawned descendants (both .jsonl and .jsonl.zst twins); fails closed on null rolloutPath. */
export async function vetSpawnedChildDescendants(args: {
  group: DbGroup
  children: readonly CodexStateThreadDescendant[]
  protectedRoots: readonly ProtectedRoot[]
  archivedOf: (h: string) => Promise<readonly string[] | 'blocked' | null>
  isPendingTargetThread?: (id: string) => boolean
  shouldDeletePath?: (p: string) => Promise<boolean>
  isChildOpen?: (id: string) => Promise<boolean>
  isChildReferenced?: (id: string) => Promise<boolean>
}): Promise<GroupInspectOutcome> {
  const archLists = await Promise.all(
    args.group.homes.map(async ({ homePath }) => ({
      homePath,
      names: await args.archivedOf(homePath)
    }))
  )
  if (archLists.some((a) => a.names === null || a.names === 'blocked')) {
    return archLists.some((a) => a.names === null)
      ? { kind: 'unreadable', error: 'Could not list archived_sessions.' }
      : { kind: 'blocked', block: 'spawnedChild' }
  }
  const results = await Promise.all(
    args.children.map(async (child) => {
      if (args.isPendingTargetThread?.(child.id)) {
        return { kind: 'blocked' as const, block: { waitOn: `spawn:${child.id}` as const } }
      }
      if (
        !child.rolloutPath ||
        (args.isChildOpen && (await args.isChildOpen(child.id))) ||
        (args.isChildReferenced && (await args.isChildReferenced(child.id)))
      ) {
        return { kind: 'blocked' as const, block: 'spawnedChild' as const }
      }
      const paths = [
        ...rolloutPathWithZstTwin(child.rolloutPath),
        ...archLists.flatMap(({ homePath, names }) =>
          Array.isArray(names)
            ? names
                .filter((n) => codexRolloutThreadId(n) === child.id)
                .map((n) => join(homePath, 'archived_sessions', n))
            : []
        )
      ]
      const checks = await Promise.all(
        [...new Set(paths)].map(async (p): Promise<'absent' | 'blocked' | TrackedChildFile> => {
          const safe = await isPathSafeOutsideProtectedRoots(p, args.protectedRoots)
          if (!safe.safe || !safe.exists) {
            return safe.safe ? 'absent' : 'blocked'
          }
          const ok = args.shouldDeletePath && (await args.shouldDeletePath(p))
          const st = ok ? await lstat(p, { bigint: true }).catch(() => null) : null
          const content = st && (st.ino === 0n ? `path:${p}` : `${st.dev}:${st.ino}`)
          return st?.isFile() && content
            ? { path: p, size: Number(st.size), content, nlink: st.nlink }
            : 'blocked'
        })
      )
      return checks.includes('blocked')
        ? { kind: 'blocked' as const, block: 'spawnedChild' as const }
        : {
            kind: 'ok' as const,
            entry: [child.id, child.rolloutPath] satisfies [string, string],
            files: checks.filter((x): x is TrackedChildFile => typeof x === 'object')
          }
    })
  )
  const tracked = new Map<string, TrackedChildFile>()
  const children: [string, string][] = []
  for (const r of results) {
    if (r.kind !== 'ok') {
      return r
    }
    children.push(r.entry)
    r.files.forEach((f) => tracked.set(process.platform === 'linux' ? f.path : norm(f.path), f))
  }
  return { kind: 'ok', tracked: [...tracked.values()], children }
}

export function createPendingThreadTracker(targets: readonly RolloutTarget[]) {
  const counts = new Map<string, number>()
  const bump = (p: string, d: number) => {
    const t = codexRolloutThreadId(p)
    if (t && codexPhysicalRolloutId(p) === t) {
      counts.set(t, Math.max(0, (counts.get(t) ?? 0) + d))
    }
  }
  targets.forEach((t) => bump(t.filePath, 1))
  return {
    isPending: (id: string) => (counts.get(id) ?? 0) > 0,
    markDone: (p: string) => bump(p, -1)
  }
}
