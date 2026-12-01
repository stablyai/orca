import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { RuntimeRpcCallError } from '../../../../runtime/rpc/calls/runtime-rpc-result'
import { readStructuredRuntimeRpcErrorCodes } from '../../../../../../shared/remote-runtime/rpc/runtime-rpc-error-code'
import { toSafeDisplayLine } from '../../../../../../shared/text/display-text-safety'
import {
  classifyPreservedBranchForceDeleteRefusal,
  type PreservedBranchForceDeleteFailure,
  type PreservedBranchForceDeleteRefusalCode
} from '../../../../../../shared/git/branches/preserved-branch-force-delete-refusal'

type RendererRefusalCode = 'cleanup_not_pending' | 'host_multiple_pending'

/** A refusal the renderer raised itself; carries its outcome so its text is never classified. */
export class PreservedBranchRendererRefusal extends Error {
  readonly refusalCode: RendererRefusalCode

  constructor(refusalCode: RendererRefusalCode, message: string) {
    super(message)
    this.name = 'PreservedBranchRendererRefusal'
    this.refusalCode = refusalCode
  }
}

// Anchored, unlike ipc-error.ts: a selector or Git text that merely contains wrapper words must survive.
const ELECTRON_IPC_WRAPPER = /^Error (?:invoking remote method|occurred in handler for) '[^']*':\s*/
const ERROR_CLASS_PREFIX = /^(?:[A-Za-z_$][\w$]*)?Error:\s*/

function unwrapElectronIpcMessage(message: string): string {
  const unwrapped = message.replace(ELECTRON_IPC_WRAPPER, '')
  return unwrapped === message ? message : unwrapped.replace(ERROR_CLASS_PREFIX, '')
}

function refusalCodeForStructuredCode(code: string): PreservedBranchForceDeleteRefusalCode | null {
  switch (code) {
    case 'repo_not_found':
      return 'project_unavailable'
    case 'runtime_unavailable':
      return 'runtime_unavailable'
    default:
      return null
  }
}

export function toPreservedBranchForceDeleteFailure(
  err: unknown,
  branchName: string
): PreservedBranchForceDeleteFailure {
  const error = err instanceof Error ? err.message : String(err)
  if (err instanceof PreservedBranchRendererRefusal) {
    return { ok: false, error, detail: error.trim(), refusalCode: err.refusalCode }
  }
  // RPC failures never carry an Electron wrapper, so their host text is left exactly as sent.
  const detail = (
    err instanceof Error && !(err instanceof RuntimeRpcCallError)
      ? unwrapElectronIpcMessage(error)
      : error
  ).trim()
  // Infers display copy only: codes and text come from the host and prove nothing about origin.
  // The outermost specific code wins, so a timeout or forbidden envelope is never read as its message.
  const specificCode = readStructuredRuntimeRpcErrorCodes(err).find(
    (code) => code !== 'runtime_error'
  )
  const refusalCode =
    specificCode === undefined
      ? classifyPreservedBranchForceDeleteRefusal(detail, branchName)
      : refusalCodeForStructuredCode(specificCode)
  return { ok: false, error, detail, refusalCode }
}

/** First-strong isolate (plain-text <bdi>) for string-only surfaces such as toast titles. Strips bidi
 * and line-separator controls first: an embedded PDI would otherwise end the isolate early. */
export function isolateBidi(text: string): string {
  return `\u2068${toSafeDisplayLine(text)}\u2069`
}

export type PreservedBranchFailureCopy =
  | { kind: 'reason'; reason: string; fullText?: string }
  | { kind: 'standalone'; text: string }

const LINE_BREAK = /\r\n|[\r\n\u2028\u2029\u0085]/
const MAX_REASON_CODE_POINTS = 200

export function compactFailureDetail(
  detail: string,
  t: Translate = translate
): { reason: string; fullText?: string } {
  const lines = detail.split(LINE_BREAK).map(toSafeDisplayLine)
  const firstLine = lines.find(Boolean)
  if (!firstLine) {
    return { reason: t('auto.store.slices.worktrees.0216895fb5', 'Failed to delete branch') }
  }
  // Code points, so the cap never leaves a lone surrogate.
  const codePoints = Array.from(firstLine)
  const reason =
    codePoints.length > MAX_REASON_CODE_POINTS
      ? `${codePoints.slice(0, MAX_REASON_CODE_POINTS).join('')}\u2026`
      : firstLine
  const fullText = lines.join('\n').trim()
  return fullText === reason ? { reason } : { reason, fullText }
}

function refusalReason(code: PreservedBranchForceDeleteRefusalCode, t: Translate): string {
  switch (code) {
    case 'cleanup_not_pending':
      return t('workspaceDeletion.branchRefusal.notPending', 'No longer pending deletion.')
    case 'branch_checked_out':
      return t('workspaceDeletion.branchRefusal.checkedOut', 'Checked out in another worktree.')
    case 'branch_moved':
      return t('workspaceDeletion.branchRefusal.moved', 'Changed since the workspace was deleted.')
    case 'host_ambiguous':
      return t('workspaceDeletion.branchRefusal.hostAmbiguous', 'Matches more than one host.')
    case 'project_unavailable':
      return t('workspaceDeletion.branchRefusal.projectUnavailable', 'Project not found.')
    case 'runtime_unavailable':
      return t('workspaceDeletion.branchRefusal.runtimeUnavailable', 'Host unavailable.')
    case 'folder_workspace':
      return t(
        'workspaceDeletion.branchRefusal.folderWorkspace',
        'Folder workspaces have no Git branches.'
      )
    case 'missing_saved_commit':
      return t('workspaceDeletion.branchRefusal.missingCommit', 'No saved commit to compare.')
    case 'invalid_branch_name':
      return t('workspaceDeletion.branchRefusal.invalidName', 'Invalid branch name.')
  }
}

export function hostMultiplePendingMessage(branchName: string, t: Translate = translate): string {
  return t(
    'auto.store.slices.worktrees.preservedBranchCleanupHostAmbiguous',
    'Multiple preserved branch cleanups are pending for "{{value0}}"; specify the host.',
    { value0: branchName }
  )
}

/** Display copy only. Reasons never name the branch; standalone text already does. */
export function preservedBranchFailureCopy(
  failure: PreservedBranchForceDeleteFailure,
  branchName: string,
  t: Translate = translate
): PreservedBranchFailureCopy {
  switch (failure.refusalCode) {
    case null:
      return { kind: 'reason', ...compactFailureDetail(failure.detail, t) }
    case 'host_multiple_pending':
      return {
        kind: 'standalone',
        text: hostMultiplePendingMessage(isolateBidi(branchName), t)
      }
    default:
      return { kind: 'reason', reason: refusalReason(failure.refusalCode, t) }
  }
}

export function preservedBranchFailureTitle(
  copy: PreservedBranchFailureCopy,
  branchName: string,
  t: Translate = translate
): string {
  return copy.kind === 'standalone'
    ? t('auto.store.slices.worktrees.0216895fb5', 'Failed to delete branch')
    : t('workspaceDeletion.branchRefusal.singleTitle', 'Couldn\'t delete "{{branch}}"', {
        branch: isolateBidi(branchName)
      })
}
