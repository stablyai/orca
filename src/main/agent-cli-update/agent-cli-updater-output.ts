import { redactSecretLike } from '#shared/crash-reporting/crash-report-redaction'
import { englishTranslate } from '#shared/i18n/english-translate'
import { getRuntimeDesktopSurface } from '../runtime/construction/runtime-desktop-surface'
import { agentCliVersionReadNote } from './agent-cli-version-read-note'
import type {
  AgentCliUpdateAgent,
  AgentCliUpdateRunResult
} from '../../shared/agent-launch/installation/agent-cli-update'
import { compareAppVersions } from '../../shared/app-lifecycle/identity/app-version'
import type { OwnAgentCli } from './agent-cli-own-install'
import type { UpdaterRun } from './agent-cli-updater-process'
import { npmFailureReason, stripNpmTempLogPointers, type NpmRunLogs } from './agent-cli-npm-failure'
import { stripAnsiEscapeSequences } from '../../shared/terminal/protocol/escape/ansi-escape-sequences'

// Spinners send the cursor back to the line start with a large count (e.g. ESC[999D); a short move
// only nudges within the line, so it stays text-preserving.
// oxlint-disable-next-line no-control-regex -- ESC is the sequence being matched.
const BACK_TO_LINE_START = /\u001b\[\d{3,}D/g

/**
 * An updater's output as a person reads it after the fact: plain text, and a spinner or progress
 * line that redraws itself (carriage return, or the cursor sent back to the line start) keeps only
 * its last frame.
 */
export function plainUpdaterOutput(text: string): string {
  return text
    .replace(BACK_TO_LINE_START, '\r')
    .split('\n')
    .map((line) => {
      const frames = stripAnsiEscapeSequences(line).split('\r')
      return frames.findLast((frame) => frame.trim() !== '') ?? ''
    })
    .join('\n')
    .trim()
}

export async function manualUpdateResult(
  agent: AgentCliUpdateAgent,
  updated: OwnAgentCli,
  before: string | null,
  after: string | null,
  latest: string | null,
  result: UpdaterRun,
  command: string,
  npm: NpmRunLogs
): Promise<AgentCliUpdateRunResult> {
  // The version decides when readable: a failed run that leaves the CLI at the latest release is done
  // (e.g. a wrapper around a desktop app's CLI), and a clean exit still behind it (e.g. Homebrew) is not.
  const cleanExit = result.code === 0 && result.stoppedBecause === null
  const verifiedWithoutManifest =
    agent !== 'antigravity' || (before && after && compareAppVersions(after, before) > 0)
  const current =
    after && latest ? compareAppVersions(after, latest) >= 0 : cleanExit && verifiedWithoutManifest
  if (current) {
    return { ok: true }
  }
  let outcome = result.stoppedBecause
  if (!outcome && agent === 'antigravity') {
    const translate = getRuntimeDesktopSurface().translateNotification ?? englishTranslate
    const messages = [
      result.code === null
        ? translate('agentCliUpdate.missingExitCode', 'The updater ended without an exit code.')
        : translate('agentCliUpdate.exitCode', 'Updater exit code: {{code}}.', {
            code: result.code
          })
    ]
    if (before && after === before) {
      messages.push(
        translate('agentCliUpdate.versionUnchanged', 'The installed version did not change.')
      )
    }
    if (!latest && after) {
      messages.push(
        translate('agentCliUpdate.releaseUnverified', 'Orca could not verify the latest release.')
      )
    }
    outcome = messages.join(' ')
  }
  const output = [outcome ?? '', result.output].map(plainUpdaterOutput).filter(Boolean).join('\n')
  // Names the copy Orca reads, so an update that landed in another install (e.g. one shadowed by an
  // earlier PATH entry) is visible in the failure view.
  const location =
    updated.realPath === updated.program
      ? updated.program
      : `${updated.program} (${updated.realPath})`
  const reads = agentCliVersionReadNote(agent, location, after, latest)
  const ran = await stripNpmTempLogPointers([output, reads].filter(Boolean).join('\n\n'), npm.dir)
  // Compare the original text so redaction doesn't change npm's duplicate check.
  const reason = await npmFailureReason({
    agent,
    npm,
    realPath: updated.realPath,
    output: ran,
    installed: after,
    latest,
    endedOnItsOwn: result.stoppedBecause === null
  }).catch(() => '')
  // First, where every client's failure view starts: an updater's own output can run long.
  const diagnostic = [reason, ran].filter(Boolean).join('\n\n')
  return {
    ok: false,
    output: agent === 'antigravity' ? redactSecretLike(diagnostic) : diagnostic,
    command,
    ...(latest ? { latestVersion: latest } : {})
  }
}
