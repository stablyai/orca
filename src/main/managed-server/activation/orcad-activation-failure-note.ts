/** Why this desktop's last activation on a host failed, so a fence it left behind can say so instead of only "may still be working". In process only; cleared once an activation or recovery settles. */
import { redactSecretLike } from '../../../shared/crash-reporting/crash-report-redaction'
import { errorMessage } from '../../../shared/errors/error-message'
import { escapeTerminalControlCharacters } from '../../../shared/terminal/output/terminal-control-character-escape'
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

/**
 * One line of the failure. A failed command's message quotes the command first, which alone can fill the note,
 * so use the last line it printed: system SSH prints its own warnings before the host's error.
 * Redact first: a secret can span lines.
 */
function failureLine(error: unknown): string {
  if (isSshCommandExitError(error) && error.output?.trim()) {
    const lastLine = redactSecretLike(error.output).trim().split(/\r?\n/u).at(-1) ?? ''
    return `A remote command failed (exit ${error.exitCode}): ${lastLine.trim()}`
  }
  return redactSecretLike(errorMessage(error)).split(/\r?\n/u)[0]?.trim() ?? ''
}

/** One line, with tokens and keys redacted and control characters escaped: never a stack or an environment. */
export function shortOrcadActivationFailureReason(error: unknown): string {
  return ellipsizeCodeUnits(
    escapeTerminalControlCharacters(failureLine(error), true),
    MAX_REASON_LENGTH
  )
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
