import * as re from '@/lib/source-control/remote/source-control-remote-error'
import * as gitErr from '../../../../shared/git/remotes/git-remote-error'
import { isPushHookFailure } from '../../../../shared/source-control/recovery/source-control-push-failure'
import { isWslDistroNotRunningRefusal } from '../../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import * as rpcErr from '../../../../shared/remote-runtime/remote-runtime-client-error-classification'
import type { TelemetrySettings } from '../../../../shared/telemetry/telemetry-settings-types'
import * as s from '../../../../shared/telemetry/schemas/telemetry-workflow-outcome-schemas'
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
  /permission denied|permission to .* denied|access denied|access is denied|\b403\b|protected branch|pre-receive hook declined|not authorized|write access to repository not granted|\b(?:eacces|eperm)\b/i
const TIMEOUT_RE = /\b(?:etimedout|timed out|timeout)\b/i
const NET_RE =
  /could not resolve host|network is unreachable|failed to connect|connection refused|connection reset|remote end hung up|unable to access|network error|could not read from remote repository|\b(?:econnrefused|econnreset|enotfound|eai_again|enetunreach|ehostunreach)\b/i
const stageFail = (st: GitStage): s.GitRemoteFailedReason =>
  st === 'verify'
    ? 'member_verification'
    : st === 'upstream'
      ? 'upstream_read_failed'
      : `${st}_failed`

export type WorkspaceDeleteErrorPhase = 'archive_preparation' | 'removal_dispatch' | 'local_cleanup'
export type WorkflowTelemetryInput = Pick<TelemetrySettings, 'optedIn' | 'installId'> | undefined
type Tel = WorkflowTelemetryInput
type Ev = s.WorkflowOutcomeEventName
type Cls = s.WorkflowOutcomeResultClass
type GitOp = s.GitRemoteOutcomeOperation
type GitStage = s.GitRemoteOutcomeStage

export const isWorkflowOutcomeCohortSelected = (t: Tel): boolean =>
  t?.optedIn === true && s.isWorkflowOutcomeSampledInstallId(t.installId)

const openSlot = (t: Tel, e: Ev, k: string, c: Cls) => {
  const i = isWorkflowOutcomeCohortSelected(t) ? s.workflowOutcomeSlotForParts(e, k, c) : null
  return i === null || emitted.has(i) ? null : i
}
const claim = (t: Tel, e: Ev, k: string, c: Cls) => {
  const i = openSlot(t, e, k, c)
  return i !== null && (emitted.add(i), true)
}

export const hasWorkspaceDeleteFailureSlot = (t: Tel, m: s.WorkspaceDeleteOutcomeMode) =>
  openSlot(t, 'workspace_delete_outcome', m, 'blocked') !== null ||
  openSlot(t, 'workspace_delete_outcome', m, 'failed') !== null
export const hasEditorExternalRefreshFailureSlot = (t: Tel, op: 'content' | 'diff') =>
  openSlot(t, 'editor_external_refresh_outcome', op, 'failed') !== null

export function classifyTransportError(err: unknown, raw: string, code = '') {
  const rep = rpcErr.toRemoteRuntimeClientErrorLike(err)
  const c = (code || rep.code || '').toLowerCase()
  return gitErr.isExecKilledError(err) ||
    /^(?:timeout|runtime_timeout|etimedout)$/.test(c) ||
    TIMEOUT_RE.test(raw)
    ? ('timeout' as const)
    : isWslDistroNotRunningRefusal(err) ||
        rpcErr.isRuntimeRpcQueueOverloadError(rep) ||
        rpcErr.isRecoverableRemoteRuntimeConnectionError(rep) ||
        /^(?:econnrefused|econnreset|enotfound|enetunreach|ehostunreach)$/.test(c) ||
        NET_RE.test(raw)
      ? ('offline' as const)
      : /^(?:eacces|eperm|permission_denied|forbidden)$/.test(c) || PERM_RE.test(raw)
        ? ('permission' as const)
        : null
}

export function classifyGitRemoteOutcomeError(op: GitOp, stage: GitStage, err: unknown) {
  const raw = re.unwrapRemoteOperationRawError(err) ?? ''
  const tr = classifyTransportError(err, raw)
  if (stage === 'verify') {
    const reason: s.GitRemoteFailedReason =
      tr === 'timeout' ? 'timeout' : tr === 'offline' ? 'network' : 'member_verification'
    return { result: 'failed' as const, reason }
  }
  if (!raw || raw.startsWith(gitErr.PUSH_TRACKING_FAILURE_PREFIX)) {
    return {
      result: 'failed' as const,
      reason: raw ? ('tracking_setup' as const) : stageFail(stage)
    }
  }
  const merge =
    (re.UNCONCLUDED_MERGE_ERROR_PATTERN.test(raw) && ('unresolved_merge' as const)) ||
    (re.FRESH_MERGE_CONFLICT_ERROR_PATTERN.test(raw) && ('merge_conflict' as const)) ||
    null
  if (merge) {
    return { result: 'blocked' as const, reason: merge }
  }
  if (stage === 'push' && gitErr.classifySubmodulePushFailure(raw) !== null) {
    return { result: 'failed' as const, reason: 'submodule_push' as const }
  }
  const fp = op === 'force_push'
  const blocked: s.GitRemoteBlockedReason | null =
    (fp && raw === re.FORCE_PUSH_DESTINATION_UNVERIFIED_MESSAGE && 'no_upstream') ||
    (fp && raw === re.FORCE_PUSH_DESTINATION_CHANGED_MESSAGE && 'lease_rejected') ||
    (stage === 'push' && isPushHookFailure(raw) && 'push_hook') ||
    (stage === 'push' && fp && re.FORCE_PUSH_REJECTED_PATTERN.test(raw) && 'lease_rejected') ||
    (stage === 'push' && re.PUSH_REJECTED_PATTERN.test(raw) && 'non_fast_forward') ||
    (re.LOCAL_CHANGES_BLOCKED_PATTERN.test(raw) && 'local_changes') ||
    (re.UNTRACKED_FILES_BLOCKED_PATTERN.test(raw) && 'untracked_files') ||
    (stage === 'pull' && FF_ONLY_RE.test(raw) && 'ff_only') ||
    ((gitErr.isNoUpstreamError(err) || NO_UPSTREAM_RE.test(raw)) && 'no_upstream') ||
    null
  if (blocked) {
    return { result: 'blocked' as const, reason: blocked }
  }
  const failed: s.GitRemoteFailedReason =
    ((err instanceof re.SyncRequiresReviewError || VERIFY_RE.test(raw)) && 'member_verification') ||
    ((raw.includes(gitErr.GIT_AUTHENTICATION_FAILED_MESSAGE) || AUTH_RE.test(raw)) &&
      'authentication') ||
    (tr === 'offline' ? 'network' : tr) ||
    stageFail(stage)
  return { result: 'failed' as const, reason: failed }
}

type GitArgs = ['success', boolean?] | ['blocked', s.GitRemoteBlockedReason]
export function recordGitRemote(t: Tel, operation: GitOp, stage: GitStage, ...a: GitArgs) {
  if (!claim(t, 'git_remote_outcome', operation, a[0])) {
    return
  }
  if (a[0] === 'blocked') {
    track('git_remote_outcome', { operation, stage, result: 'blocked', reason: a[1] })
  } else if (
    a[1] === true &&
    (operation === 'sync' || operation === 'pull' || operation === 'fast_forward')
  ) {
    track('git_remote_outcome', { operation, stage, result: 'success_with_stash_conflict' })
  } else {
    track('git_remote_outcome', { operation, stage, result: 'success' })
  }
}

export function recordGitRemoteError(t: Tel, operation: GitOp, stage: GitStage, error: unknown) {
  try {
    if (
      openSlot(t, 'git_remote_outcome', operation, 'blocked') !== null ||
      openSlot(t, 'git_remote_outcome', operation, 'failed') !== null
    ) {
      const v = classifyGitRemoteOutcomeError(operation, stage, error)
      if (claim(t, 'git_remote_outcome', operation, v.result)) {
        track('git_remote_outcome', { operation, stage, ...v })
      }
    }
  } catch {}
}

type DelArgs =
  | ['success', boolean?]
  | ['blocked', s.WorkspaceDeleteBlockedReason]
  | ['failed', s.WorkspaceDeleteFailedReason]
export function recordWorkspaceDelete(
  t: Tel,
  mode: s.WorkspaceDeleteOutcomeMode,
  archive: s.WorkspaceDeleteArchive,
  ...a: DelArgs
) {
  if (claim(t, 'workspace_delete_outcome', mode, a[0])) {
    track(
      'workspace_delete_outcome',
      a[0] === 'success'
        ? { mode, archive, result: a[1] ? 'mirror_only' : 'success' }
        : a[0] === 'blocked'
          ? { mode, archive, result: 'blocked', reason: a[1] }
          : { mode, archive, result: 'failed', reason: a[1] }
    )
  }
}

type EdArgs =
  | ['content' | 'diff' | 'watch_install', 'success']
  | ['watch_lost', 'failed', 'watch_lost']
  | ['watch_install', 'failed', 'watch_unavailable' | 'watch_rejected']
  | ['content', 'failed', 'missing' | 'permission' | 'offline' | 'timeout' | 'read_failed']
  | ['diff', 'failed', 'missing' | 'permission' | 'offline' | 'timeout' | 'diff_failed']

export function recordEditorRefresh(t: Tel, ...a: EdArgs) {
  if (claim(t, 'editor_external_refresh_outcome', a[0], a[1])) {
    track(
      'editor_external_refresh_outcome',
      a[1] === 'success'
        ? { operation: a[0], result: 'success' }
        : a[0] === 'watch_lost'
          ? { operation: 'watch_lost', result: 'failed', reason: 'watch_lost' }
          : a[0] === 'watch_install'
            ? { operation: 'watch_install', result: 'failed', reason: a[2] }
            : a[0] === 'content'
              ? { operation: 'content', result: 'failed', reason: a[2] }
              : { operation: 'diff', result: 'failed', reason: a[2] }
    )
  }
}

export const __resetWorkflowOutcomeTelemetryForTests = () => emitted.clear()
