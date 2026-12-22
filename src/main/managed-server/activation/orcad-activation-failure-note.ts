/** Why this desktop's last activation on a host failed, so a fence it left behind can say so instead of only "may still be working". In process only; cleared once an activation or recovery settles. */
import { redactSecretLike } from '../../../shared/crash-reporting/crash-report-redaction'
import { errorMessage } from '../../../shared/errors/error-message'
import { ellipsizeCodeUnits } from '../../../shared/text/surrogate-safe-text-slice'
import { isSshCommandExitError } from '../../ssh/remote-exec/remote-exec-command'
import type { OrcadRemoteExecTarget } from '../install/orcad-remote-runtime-control'
import { orcadActivationTransactionRoot } from './orcad-activation-transaction'

const MAX_REASON_LENGTH = 240

type NoteTarget = OrcadRemoteExecTarget & { remoteHome: string }

const failures = new Map<string, string>()

/** Null when the host can't name itself; a note must never replace the error it describes. */
function orcadActivationHostKey(options: NoteTarget): string | null {
  try {
    const target = options.conn.getTarget()
    const kind = 'kind' in target ? target.kind : 'ssh'
    return `${kind}:${target.id}\0${orcadActivationTransactionRoot(options.host, options.remoteHome)}`
  } catch {
    return null
  }
}

/** A failed command's message quotes the command first, which alone can fill the note; keep what it printed. */
function failureText(error: unknown): string {
  return isSshCommandExitError(error) && error.output
    ? `A remote command failed (exit ${error.exitCode}): ${error.output}`
    : errorMessage(error)
}

/** The message's first line, with tokens and keys redacted: never a stack or an environment. */
export function shortOrcadActivationFailureReason(error: unknown): string {
  const firstLine = failureText(error).split(/\r?\n/u)[0]?.trim() ?? ''
  return ellipsizeCodeUnits(redactSecretLike(firstLine), MAX_REASON_LENGTH)
}

export function noteOrcadActivationFailure(options: NoteTarget, error: unknown): void {
  const key = orcadActivationHostKey(options)
  const reason = shortOrcadActivationFailureReason(error)
  if (key !== null && reason) {
    failures.set(key, reason)
  }
}

export function clearOrcadActivationFailure(options: NoteTarget): void {
  const key = orcadActivationHostKey(options)
  if (key !== null) {
    failures.delete(key)
  }
}

export function lastOrcadActivationFailure(options: NoteTarget): string | null {
  const key = orcadActivationHostKey(options)
  return key === null ? null : (failures.get(key) ?? null)
}
