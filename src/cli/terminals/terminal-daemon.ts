import type { CommandHandler } from '../dispatch/dispatch'
import {
  describePtyProcessCeiling,
  type PtyProcessCeilingState
} from '../../shared/terminal/pty/native-process/pty-process-ceiling-state'
import type {
  PausedProcessTree,
  PausedProcessTreeOutcome
} from '../../shared/terminal/pty/admission/paused-process-tree'
import { getOptionalStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { followUpServerFlag } from '../hosts/remote-server-selection'
import { RuntimeClientError } from '../runtime/connection/types'

type SeveredDaemonStatus = {
  pid: number
  linuxStartTicks: string
  bootId: string
  liveSessionCount: number | null
}

type DaemonLiveness = {
  verdict: 'live' | 'unverifiable' | 'exited'
  pid: number | null
  detail: string
  processCeiling: PtyProcessCeilingState | null
}

/** `daemon` is absent from hosts that predate the liveness report. */
type SeveredStatusResult = { severed: SeveredDaemonStatus | null; daemon?: DaemonLiveness }

type RestartResult =
  | { status: 'restarted'; killedCount: number }
  | { status: 'refused'; reason: 'not-severed' | 'replaced' | 'unverifiable' }

const REFUSAL_MESSAGES: Record<Extract<RestartResult, { status: 'refused' }>['reason'], string> = {
  'not-severed': 'The terminal daemon has its program files; nothing to restart.',
  replaced: 'The terminal daemon was already replaced; nothing was stopped.',
  unverifiable: 'The host could not verify the daemon process, so nothing was stopped.'
}

function describeSessions(count: number | null): string {
  return count === null
    ? 'an unknown number of running terminals'
    : `${count} running terminal${count === 1 ? '' : 's'}`
}

function formatDaemonLiveness(daemon: DaemonLiveness | undefined): string[] {
  if (!daemon) {
    return [
      'Terminal daemon: unverifiable — this Orca server does not report whether it is running.'
    ]
  }
  const lines = [
    `Terminal daemon: ${daemon.verdict}${daemon.pid === null ? '' : ` (pid ${daemon.pid})`} — ${daemon.detail}.`
  ]
  if (daemon.verdict === 'live') {
    lines.push(`Terminal process ceiling: ${describePtyProcessCeiling(daemon.processCeiling)}`)
  }
  return lines
}

export function formatSeveredDaemonStatus(
  result: SeveredStatusResult,
  serverFlag?: string
): string {
  const severed = result.severed
  const liveness = formatDaemonLiveness(result.daemon)
  // An exited daemon hosts nothing; do not print stale severed-state details.
  if (!severed || result.daemon?.verdict === 'exited') {
    return liveness.join('\n')
  }
  return [
    `Terminal daemon PID ${severed.pid} is running without its program files (the AppImage it started from is gone).`,
    `It still hosts ${describeSessions(severed.liveSessionCount)}. New terminals are not kept across restarts until it is restarted.`,
    'Restarting ENDS those processes. Agents that support resume can be resumed afterwards; shells and other jobs cannot.',
    `Run \`orca terminal-daemon restart --yes${serverFlag ? ` ${serverFlag}` : ''}\` when your agents are idle.`,
    ...liveness
  ].join('\n')
}

function formatPausedProcesses(trees: readonly PausedProcessTree[], serverFlag?: string): string {
  if (trees.length === 0) {
    return 'No paused processes.'
  }
  const suffix = serverFlag ? ` ${serverFlag}` : ''
  return trees
    .map(({ id, sessionId, pausedAt, processCount, title }) =>
      [
        `${title ?? sessionId}: ${processCount} paused process${processCount === 1 ? '' : 'es'} since ${new Date(pausedAt).toLocaleString()}`,
        `  Resume: orca terminal-daemon paused --resume ${id}${suffix}`,
        `  Kill:   orca terminal-daemon paused --kill ${id}${suffix}`
      ].join('\n')
    )
    .join('\n')
}

export const TERMINAL_DAEMON_HANDLERS: Record<string, CommandHandler> = {
  'terminal-daemon paused': async ({ client, json, flags }) => {
    const resume = getOptionalStringFlag(flags, 'resume')
    const kill = getOptionalStringFlag(flags, 'kill')
    if (resume && kill) {
      throw new RuntimeClientError('invalid_argument', 'Pass --resume or --kill, not both.')
    }
    const id = resume ?? kill
    if (id) {
      const result = await client.call<{ outcome: PausedProcessTreeOutcome }>(
        'terminalDaemon.settlePausedProcesses',
        { id, action: resume ? 'resume' : 'kill' }
      )
      if (result.result.outcome === 'unsettled') {
        throw new RuntimeClientError(
          'runtime_error',
          'Some of these processes could not be reached, so they are still listed. Try again.'
        )
      }
      printResult(result, json, ({ outcome }) =>
        outcome === 'not-found'
          ? 'No paused processes have that id; they may already be settled.'
          : resume
            ? 'Resumed.'
            : 'Killed.'
      )
      return
    }
    const listed = await client.call<{ trees: PausedProcessTree[] }>(
      'terminalDaemon.pausedProcesses'
    )
    printResult(listed, json, ({ trees }) =>
      formatPausedProcesses(trees, followUpServerFlag(flags))
    )
  },
  'terminal-daemon status': async ({ flags, client, json }) => {
    const result = await client.call<SeveredStatusResult>('terminalDaemon.severedStatus')
    printResult(result, json, (value) =>
      formatSeveredDaemonStatus(value, followUpServerFlag(flags))
    )
  },
  'terminal-daemon restart': async ({ client, json, flags }) => {
    const status = await client.call<SeveredStatusResult>('terminalDaemon.severedStatus')
    const severed = status.result.severed
    if (!severed) {
      printResult(status, json, () => REFUSAL_MESSAGES['not-severed'])
      return
    }
    if (flags.get('yes') !== true) {
      throw new RuntimeClientError(
        'confirmation_required',
        `Restarting the terminal daemon ends ${describeSessions(severed.liveSessionCount)}. Re-run with --yes to confirm.`
      )
    }
    const result = await client.call<RestartResult>('terminalDaemon.restartSevered', {
      pid: severed.pid,
      linuxStartTicks: severed.linuxStartTicks,
      bootId: severed.bootId
    })
    printResult(result, json, (value) =>
      value.status === 'restarted'
        ? `Restarted the terminal daemon; ended ${describeSessions(value.killedCount)}.`
        : REFUSAL_MESSAGES[value.reason]
    )
  }
}
