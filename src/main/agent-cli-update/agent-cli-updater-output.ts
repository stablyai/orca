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
  after: string | null,
  latest: string | null,
  result: UpdaterRun,
  command: string,
  npm: NpmRunLogs
): Promise<AgentCliUpdateRunResult> {
  // Spinners and colours mean nothing outside a terminal; every client shows this as plain text.
  const output = [result.output, result.stoppedBecause ?? '']
    .map((text) => plainUpdaterOutput(text))
    .filter(Boolean)
    .join('\n')
  if (agent === 'hermes') {
    // The launcher can report the new version before the gateway has adopted it.
    if (result.stoppedBecause || result.code !== 0) {
      return { ok: false, output: output || 'Hermes did not finish updating.', command }
    }
    if (
      /still running live work|restart (?:is )?(?:deferred|pending)|restart (?:it |them )?manually|gateway[^\n]*not restarted|update incomplete|could not restart (?:the |every )?gateway/i.test(
        output
      )
    ) {
      return {
        ok: false,
        output: `Check your Hermes gateways after active turns finish.\n\n${output}`,
        command
      }
    }
  }
  // The version decides when readable: a failed run that leaves the CLI at the latest release is done
  // (e.g. a wrapper around a desktop app's CLI), and a clean exit still behind it (e.g. Homebrew) is not.
  const current =
    after && latest
      ? compareAppVersions(after, latest) >= 0
      : result.code === 0 && result.stoppedBecause === null
  if (current) {
    return { ok: true }
  }
  // Names the copy Orca reads, so an update that landed in another install (e.g. one shadowed by an
  // earlier PATH entry) is visible in the failure view.
  const location =
    updated.realPath === updated.program
      ? updated.program
      : `${updated.program} (${updated.realPath})`
  const reads = agentCliVersionReadNote(agent, location, after, latest)
  const ran = await stripNpmTempLogPointers([output, reads].filter(Boolean).join('\n\n'), npm.dir)
  // The update has run by now; a reason that can't be read must not cost its result.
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
  return {
    ok: false,
    output: [reason, ran].filter(Boolean).join('\n\n'),
    command,
    ...(latest ? { latestVersion: latest } : {})
  }
}
