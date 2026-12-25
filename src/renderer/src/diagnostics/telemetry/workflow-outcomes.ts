import * as re from '@/lib/source-control/remote/source-control-remote-error'
import * as gitErr from '../../../../shared/git/remotes/git-remote-error'
import { isPushHookFailure } from '../../../../shared/source-control/recovery/source-control-push-failure'
import { isWslDistroNotRunningRefusal } from '../../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import * as rpcErr from '../../../../shared/remote-runtime/remote-runtime-client-error-classification'
import * as rm from '../../../../shared/worktree/removal/removal'
import type { RemoveWorktreeResult } from '../../../../shared/worktree/create-types'
import { errorMessage } from '../../../../shared/errors/error-message'
import type { TelemetrySettings } from '../../../../shared/telemetry/telemetry-settings-types'
import * as sc from '../../../../shared/telemetry/schemas/telemetry-workflow-outcome-schemas'
import { track } from './telemetry'

const emitted = new Set<number>()
const FF_ONLY_RE =
  /not possible to fast-forward|cannot fast-forward|divergent branches and need to specify how to reconcile|need to specify how to reconcile divergent branches|Pull needs a Git pull policy for divergent branches/i
const NO_UPSTREAM_RE = /\b(?:no upstream|no tracking information|has no upstream)\b/i
const VERIFY_RE =
  /cannot verify task member writes|repository could not be verified|update the workspace host to verify/i
const AUTH_RE =
  /authentication failed|could not read username|could not read password|unable to get password|terminal prompts disabled|invalid username or token|bad credentials|permission denied \(publickey|host key verification failed/i
const PERM_RE =
  /permission denied|permission to .* denied|access denied|access is denied|returned error:\s*403\b|http(?:\s+status|\/\d(?:\.\d)?)?\s+403\b|protected branch|pre-receive hook declined|not authorized|write access to repository not granted|\b(?:eacces|eperm)\b/i
const TIMEOUT_RE = /\b(?:etimedout|timed out|timeout)\b/i
const NET_RE =
  /could not resolve host|network is unreachable|failed to connect|connection refused|connection reset|remote end hung up|unable to access|network error|could not read from remote repository|\b(?:econnrefused|econnreset|enotfound|eai_again|enetunreach|ehostunreach)\b/i
const REPLACED_RE =
  /^A different checkout is now at [\s\S]+; Orca left it in place\. Delete it again to remove it\.$/
const UNCONFIRMED_RE =
  /^Orca cannot confirm the checkout at [\s\S]+, so it left the folder in place\. Inspect the folder before removing it\.$/

type GitP = Parameters<typeof track<'git_remote_outcome'>>[1]
type DelP = Parameters<typeof track<'workspace_delete_outcome'>>[1]
type EdP = Parameters<typeof track<'editor_external_refresh_outcome'>>[1]
type GitOp = GitP['operation']
type GitSt = GitP['stage']
type GitFail = Extract<GitP, { result: 'failed' }>['reason']
type Ev = sc.WorkflowOutcomeEventName
type Cls = sc.WorkflowOutcomeResultClass
type DelOpts = { allowUnverifiedPtyStop?: boolean; allowFailedArchiveHook?: boolean } | undefined
type Guard = { assertCurrent: (id?: string) => void } | null | undefined
type Kept = { replacementCheckoutAtPath?: boolean; replacementCheckoutUnconfirmed?: boolean }
type DelCtx = {
  err: unknown
  error: string
  v: rm.WorktreeRemovalFailureVerdict
  wslOff: boolean
  out: RemovalOutcome
}
export type RemovalOutcome = {
  archive: DelP['archive']
  mirrorOnly?: boolean
  hostSelection?: boolean
  replyLost?: boolean
  phase: 'archive_preparation' | 'removal_dispatch' | 'local_cleanup'
}
export type WorkflowTelemetryInput = Pick<TelemetrySettings, 'optedIn' | 'installId'> | undefined
type Tel = WorkflowTelemetryInput
type Out = RemovalOutcome | undefined
type EdC = 'success' | 'failed'
type RmRes = RemoveWorktreeResult | undefined

export const isWorkflowOutcomeCohortSelected = (t: Tel): boolean =>
  t?.optedIn === true && sc.isWorkflowOutcomeSampledInstallId(t.installId)
const openSlot = (t: Tel, ev: Ev, key: string, cls: Cls) => {
  const i = isWorkflowOutcomeCohortSelected(t) ? sc.workflowOutcomeSlotForParts(ev, key, cls) : null
  return i === null || emitted.has(i) ? null : i
}
const claim = (t: Tel, ev: Ev, key: string, cls: Cls) => {
  const i = openSlot(t, ev, key, cls)
  return i !== null && (emitted.add(i), true)
}
const hasStop = (t: Tel, ev: Ev, k: string) =>
  openSlot(t, ev, k, 'blocked') !== null || openSlot(t, ev, k, 'failed') !== null
export const hasEditorExternalRefreshSlot = (t: Tel, op: 'content' | 'diff', c: EdC) =>
  openSlot(t, 'editor_external_refresh_outcome', op, c) !== null
const delMode = (o: DelOpts, p: DelOpts): DelP['mode'] =>
  (o?.allowUnverifiedPtyStop && 'force_override') ||
  (o?.allowFailedArchiveHook && 'archive_override') ||
  (p?.allowUnverifiedPtyStop && 'always_force') ||
  'confirmed'
const DQ_PATH_RE =
  /(^|[\s,(:=])"(?:~?[\\/]|\.\.?[\\/]|[a-z]:[\\/]|(?:https?|ssh|git|file):\/\/)[^"\r\n]*(?:"|(?=\r|\n|$))/gi
const SQ_OPEN_RE = /(^|[\s,(:=])'(?:~?[\\/]|\.\.?[\\/]|[a-z]:[\\/]|(?:https?|ssh|git|file):\/\/)/gi
const [EOL_RE, SEP, WS] = [/[\r\n]/g, /[\\/]/, /\s/]
export function stripQuotedErrorPaths(raw: string): string {
  const s = raw.replace(DQ_PATH_RE, '$1')
  let [out, pos, eol, colon, sq] = ['', 0, -1, (SQ_OPEN_RE.lastIndex = 0), 0]
  for (let m: RegExpExecArray | null; (m = SQ_OPEN_RE.exec(s));) {
    const from = SQ_OPEN_RE.lastIndex
    eol = from > eol ? ((EOL_RE.lastIndex = from), EOL_RE.exec(s)?.index ?? s.length) : eol
    colon = colon >= 0 && colon < from ? s.indexOf(': ', from) : colon
    const stop = colon >= 0 && colon < eol ? colon : eol
    let end = (sq = sq >= 0 && sq < from ? s.indexOf("'", from) : sq) < stop ? sq : -1
    while (end >= 0 && (sq = s.indexOf("'", end + 1)) >= 0 && sq < stop && !WS.test(s[sq - 1])) {
      end = sq
    }
    const rem = sq >= 0 && sq < stop ? sq : stop
    out += s.slice(pos, m.index + m[1].length)
    pos = SQ_OPEN_RE.lastIndex = end >= 0 && !SEP.test(s.slice(end + 1, rem)) ? end + 1 : rem
  }
  return pos ? out + s.slice(pos) : s
}
export function classifyTransportError(err: unknown, raw: string, code = '') {
  const rep = rpcErr.toRemoteRuntimeClientErrorLike(err)
  const [c, msg] = [(code || rep.code || '').toLowerCase(), stripQuotedErrorPaths(raw)]
  const isTime =
    gitErr.isExecKilledError(err) ||
    /^(?:timeout|runtime_timeout|etimedout)$/.test(c) ||
    TIMEOUT_RE.test(msg)
  const isNet =
    isWslDistroNotRunningRefusal(err) ||
    rpcErr.isRuntimeRpcQueueOverloadError(rep) ||
    rpcErr.isRecoverableRemoteRuntimeConnectionError(rep) ||
    /^(?:econnrefused|econnreset|enotfound|enetunreach|ehostunreach)$/.test(c) ||
    NET_RE.test(msg)
  const isPerm = /^(?:eacces|eperm|permission_denied|forbidden)$/.test(c) || PERM_RE.test(msg)
  return isTime ? 'timeout' : isPerm ? 'permission' : isNet ? 'offline' : null
}
export function classifyGitRemoteOutcomeError(op: GitOp, st: GitSt, err: unknown) {
  const raw = re.unwrapRemoteOperationRawError(err) ?? ''
  const tr = classifyTransportError(err, raw)
  if (st === 'verify') {
    const r: GitFail =
      tr === 'timeout' ? 'timeout' : tr === 'offline' ? 'network' : 'member_verification'
    return { result: 'failed' as const, reason: r }
  }
  const failSt: GitFail = st === 'upstream' ? 'upstream_read_failed' : `${st}_failed`
  if (!raw || raw.startsWith(gitErr.PUSH_TRACKING_FAILURE_PREFIX)) {
    return { result: 'failed' as const, reason: raw ? ('tracking_setup' as const) : failSt }
  }
  const fp = op === 'force_push'
  const blocked: Extract<GitP, { result: 'blocked' }>['reason'] | null =
    (re.UNCONCLUDED_MERGE_ERROR_PATTERN.test(raw) && 'unresolved_merge') ||
    (re.FRESH_MERGE_CONFLICT_ERROR_PATTERN.test(raw) && 'merge_conflict') ||
    (fp && raw === re.FORCE_PUSH_DESTINATION_UNVERIFIED_MESSAGE && 'no_upstream') ||
    (fp && raw === re.FORCE_PUSH_DESTINATION_CHANGED_MESSAGE && 'lease_rejected') ||
    (st === 'push' && isPushHookFailure(raw) && 'push_hook') ||
    (st === 'push' && fp && re.FORCE_PUSH_REJECTED_PATTERN.test(raw) && 'lease_rejected') ||
    (st === 'push' && re.PUSH_REJECTED_PATTERN.test(raw) && 'non_fast_forward') ||
    (re.LOCAL_CHANGES_BLOCKED_PATTERN.test(raw) && 'local_changes') ||
    (re.UNTRACKED_FILES_BLOCKED_PATTERN.test(raw) && 'untracked_files') ||
    (st === 'pull' && FF_ONLY_RE.test(raw) && 'ff_only') ||
    ((gitErr.isNoUpstreamError(err) || NO_UPSTREAM_RE.test(raw)) && 'no_upstream') ||
    null
  if (blocked) {
    return { result: 'blocked' as const, reason: blocked }
  }
  const reason: GitFail =
    (st === 'push' && gitErr.classifySubmodulePushFailure(raw) !== null && 'submodule_push') ||
    ((err instanceof re.SyncRequiresReviewError || VERIFY_RE.test(raw)) && 'member_verification') ||
    ((raw.includes(gitErr.GIT_AUTHENTICATION_FAILED_MESSAGE) || AUTH_RE.test(raw)) &&
      'authentication') ||
    (tr === 'offline' ? 'network' : tr) ||
    failSt
  return { result: 'failed' as const, reason }
}
type GitArgs = ['success', boolean?] | ['blocked', Extract<GitP, { result: 'blocked' }>['reason']]
export function recordGitRemote(t: Tel, op: GitOp, stage: GitSt, ...a: GitArgs) {
  if (claim(t, 'git_remote_outcome', op, a[0])) {
    const p: GitP =
      a[0] === 'blocked'
        ? { operation: op, stage, result: 'blocked', reason: a[1] }
        : a[1] === true && (op === 'sync' || op === 'pull' || op === 'fast_forward')
          ? { operation: op, stage, result: 'success_with_stash_conflict' }
          : { operation: op, stage, result: 'success' }
    track('git_remote_outcome', p)
  }
}
export function recordGitRemoteError(t: Tel, op: GitOp, stage: GitSt, err: unknown) {
  try {
    const v = hasStop(t, 'git_remote_outcome', op) && classifyGitRemoteOutcomeError(op, stage, err)
    if (v && claim(t, 'git_remote_outcome', op, v.result)) {
      track('git_remote_outcome', { operation: op, stage, ...v })
    }
  } catch {}
}
export async function runGitRemoteOutcome(
  getTel: () => Tel,
  op: 'push' | 'force_push',
  run: (markPush: () => void) => Promise<void>
) {
  let st: 'verify' | 'push' = 'verify'
  try {
    await run(() => (st = 'push'))
    recordGitRemote(getTel(), op, 'push', 'success')
  } catch (err) {
    recordGitRemoteError(getTel(), op, st, err)
    throw err
  }
}
const emitDel = (t: Tel, p: DelP): void => {
  const c = p.result === 'blocked' ? 'blocked' : p.result === 'failed' ? 'failed' : 'success'
  void (claim(t, 'workspace_delete_outcome', p.mode, c) && track('workspace_delete_outcome', p))
}
export function resolveArchiveDisposition(r: RmRes, w: boolean, out?: Out) {
  const v: DelP['archive'] =
    (r?.archiveHookOverride && 'waived') ||
    (r?.archiveHookRan === true && 'ran') ||
    ((r?.archiveHookSkipped !== undefined || w || r?.warning?.includes('archive hook skipped')) &&
      'skipped') ||
    'none_reported'
  return out ? (out.archive = v) : v
}
export function markHostError<T>(out: Out, err: T, make?: () => Error): T {
  const isPaired = err instanceof rm.PairedServerUpdateRequiredRemovalError
  if (out && (!make || (!isPaired && errorMessage(err) === make().message))) {
    out.hostSelection = true
  }
  return err
}
export function assertDeleteGuard(g: Guard, out: Out, id?: string) {
  try {
    g?.assertCurrent(id)
  } catch (err) {
    throw markHostError(out, err)
  }
}
export function recordDeleteResult(t: Tel, o: DelOpts, p: DelOpts, out?: Out, res?: Kept) {
  const mode = delMode(o, p)
  const r = res?.replacementCheckoutUnconfirmed ? 'checkout_unconfirmed' : 'checkout_replaced'
  const payload: DelP =
    !out || !res
      ? { mode, archive: 'none_reported', result: 'failed', reason: 'host_selection' }
      : res.replacementCheckoutAtPath === true
        ? { mode, archive: out.archive, result: 'blocked', reason: r }
        : { mode, archive: out.archive, result: out.mirrorOnly ? 'mirror_only' : 'success' }
  emitDel(t, payload)
}
export function recordDeleteCatch(t: Tel, o: DelOpts, p: DelOpts, c: DelCtx) {
  const mode = delMode(o, p)
  if (hasStop(t, 'workspace_delete_outcome', mode)) {
    const { err, error, v, out } = c
    if (v.canWaiveArchiveHook) {
      return emitDel(t, { mode, archive: 'failed', result: 'blocked', reason: 'archive_failed' })
    }
    const isId = err instanceof rm.CheckoutIdentityRefusal
    const unconf =
      (isId && error.includes('cannot confirm the checkout')) || UNCONFIRMED_RE.test(error)
    const blocked: Extract<DelP, { result: 'blocked' }>['reason'] | null =
      (err instanceof rm.PairedServerUpdateRequiredRemovalError && 'host_update_required') ||
      (isId && (unconf ? 'checkout_unconfirmed' : 'checkout_replaced')) ||
      (v.locked && 'locked') ||
      (error.includes(rm.SUBMODULE_REMOVAL_REFUSAL) && 'submodule_guard') ||
      v.forceDeleteReason ||
      (error.includes(rm.UNSAVED_DRAFTS_REMOVAL_REFUSAL) && 'unsaved_drafts') ||
      (unconf && 'checkout_unconfirmed') ||
      (REPLACED_RE.test(error) && 'checkout_replaced') ||
      null
    const reason =
      (out.hostSelection && 'host_selection') ||
      (c.wslOff && 'offline') ||
      (out.phase === 'removal_dispatch' && out.replyLost && 'reply_lost') ||
      classifyTransportError(err, error) ||
      out.phase
    const payload: DelP = blocked
      ? { mode, archive: out.archive, result: 'blocked', reason: blocked }
      : { mode, archive: out.archive, result: 'failed', reason }
    emitDel(t, payload)
  }
}
type RefreshArgs =
  | ['content' | 'diff' | 'watch_install', 'success']
  | ['content' | 'diff', 'unsupported']
  | ['watch_lost', 'failed', 'watch_lost']
  | ['watch_install', 'failed', 'watch_unavailable' | 'watch_rejected']
  | ['content' | 'diff', 'failed', 'missing' | 'permission' | 'offline' | 'timeout']
  | ['content', 'failed', 'read_failed']
  | ['diff', 'failed', 'diff_failed']
export function recordEditorRefresh(t: Tel, ...a: RefreshArgs) {
  if (claim(t, 'editor_external_refresh_outcome', a[0], a[1] === 'failed' ? 'failed' : 'success')) {
    const p = { operation: a[0], result: a[1], ...(a[1] === 'failed' ? { reason: a[2] } : {}) }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RefreshArgs matches schema variants.
    track('editor_external_refresh_outcome', p as EdP)
  }
}
export const __resetWorkflowOutcomeTelemetryForTests = () => emitted.clear()
