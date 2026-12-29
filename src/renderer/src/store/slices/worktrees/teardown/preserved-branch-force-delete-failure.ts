import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { RuntimeRpcCallError } from '../../../../runtime/rpc/calls/runtime-rpc-result'
import { readOutermostSpecificRuntimeRpcErrorCode } from '../../../../../../shared/remote-runtime/rpc/runtime-rpc-error-code'
import {
  toSafeDisplayBlock,
  toSafeDisplayLine
} from '../../../../../../shared/text/display-text-safety'
import {
  classifyPreservedBranchForceDeleteRefusal,
  type PreservedBranchForceDeleteFailure,
  type PreservedBranchForceDeleteRefusalCode
} from '../../../../../../shared/git/branches/preserved-branch-force-delete-refusal'
import { errorMessage } from '../../../../../../shared/errors/error-message'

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
  branchName: string,
  { fromElectronIpc = false }: { fromElectronIpc?: boolean } = {}
): PreservedBranchForceDeleteFailure {
  const error = errorMessage(err)
  if (err instanceof PreservedBranchRendererRefusal) {
    return { ok: false, error, detail: error.trim(), refusalCode: err.refusalCode }
  }
  // Only a rejected Electron IPC invoke carries the wrapper; web clients reach window.api over RPC.
  const unwrap = fromElectronIpc && !(err instanceof RuntimeRpcCallError)
  const detail = (unwrap ? unwrapElectronIpcMessage(error) : error).trim()
  // Infers display copy only: codes and text come from the host and prove nothing about origin.
  // The outermost specific code wins, so a timeout or forbidden envelope is never read as its message.
  const specificCode = readOutermostSpecificRuntimeRpcErrorCode(err)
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

/** Display copy only. `detail` is the unclassified host/Git text behind "Unexpected error.". */
export type PreservedBranchFailureCopy = { reason: string; detail?: string }

function refusalReason(
  code: PreservedBranchForceDeleteRefusalCode | 'host_multiple_pending',
  t: Translate
): string {
  switch (code) {
    case 'cleanup_not_pending':
      return t('workspaceDeletion.branchRefusal.notPending', 'No longer pending deletion.')
    case 'branch_checked_out':
      return t('workspaceDeletion.branchRefusal.checkedOut', 'Checked out in another worktree.')
    case 'branch_protected':
      return t('workspaceDeletion.protectedBranchDescription', 'This branch is protected.')
    case 'default_branch_unverified':
      return t(
        'workspaceDeletion.branchRefusal.unverified',
        'Could not verify the default branch. Review it in Git.'
      )
    case 'branch_moved':
      return t('workspaceDeletion.branchRefusal.moved', 'Changed since the workspace was deleted.')
    case 'host_ambiguous':
      return t('workspaceDeletion.branchRefusal.hostAmbiguous', 'Matches more than one host.')
    case 'host_multiple_pending':
      return t(
        'workspaceDeletion.branchRefusal.hostMultiplePending',
        'Pending on more than one host.'
      )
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

/** Reasons never name the branch; unclassified text keeps its lines for the Details block. */
export function preservedBranchFailureCopy(
  failure: PreservedBranchForceDeleteFailure,
  t: Translate = translate
): PreservedBranchFailureCopy {
  if (failure.refusalCode !== null) {
    return { reason: refusalReason(failure.refusalCode, t) }
  }
  const reason = t('workspaceDeletion.branchRefusal.unknown', 'Unexpected error.')
  const detail = toSafeDisplayBlock(failure.detail)
  return detail ? { reason, detail } : { reason }
}

export function preservedBranchFailureTitle(branchName: string, t: Translate = translate): string {
  return t('workspaceDeletion.branchRefusal.singleTitle', 'Couldn\'t delete "{{branch}}"', {
    branch: isolateBidi(branchName)
  })
}
