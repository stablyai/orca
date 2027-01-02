// Runs an agent CLI's own updater, stopping one that can never finish without cutting off one that is slow.

import { runProcess, spawnProcess } from '@orca/process-host'
import { createUpdaterLineOrder } from './agent-cli-updater-line-order'
import { HOST_COPY } from '#shared/host-copy/host-copy'

// Going quiet is how a download looks, so only this limit stops an updater; it leaves a slow link room.
export const UPDATER_MAX_MS = 30 * 60_000
// A child the updater left behind can hold its output open; its exit is what says it finished.
const AFTER_EXIT_MS = 5_000
const OUTPUT_BYTES = 64 * 1024
// OpenCode 1.x, Kilo and MiMo ask this of an install they don't recognise, then wait whatever stdin is.
const UNANSWERABLE_PROMPT = /Install anyways\?/
// Longer than the question, so one split across two chunks is still seen.
const PROMPT_CARRY_CHARS = 32

export type UpdaterRun = Awaited<ReturnType<typeof runProcess>> & {
  /** The kept stdout and stderr lines in the order they arrived. */
  output: string
  /** Why Orca stopped it, in the words the failure dialog shows; null when it ended on its own. */
  stoppedBecause: string | null
  stoppedBecauseCode?: string
}

export async function runAgentCliUpdater(spec: {
  program: string
  args: readonly string[]
  cwd: string
  env: Record<string, string>
  valid: () => boolean
  onStart: () => void
}): Promise<UpdaterRun> {
  const { valid, onStart, ...run } = spec
  const stop = new AbortController()
  let stoppedBecause: string | null = null
  let stoppedBecauseCode: string | undefined
  let afterExit: ReturnType<typeof setTimeout> | undefined
  const stopFor = (reason: string, code?: string): void => {
    if (stoppedBecause === null) {
      stoppedBecause = reason
      stoppedBecauseCode = code
    }
    stop.abort()
  }
  const lineOrder = createUpdaterLineOrder(OUTPUT_BYTES)
  const watchOutput = (stream: 'stdout' | 'stderr'): ((chunk: Buffer | string) => void) => {
    let tail = ''
    return (chunk) => {
      lineOrder.note(stream, chunk)
      const text = tail + chunk.toString()
      tail = text.slice(-PROMPT_CARRY_CHARS)
      if (UNANSWERABLE_PROMPT.test(text)) {
        stopFor(HOST_COPY.agentCliUpdaterUnanswerablePrompt, 'agentCliUpdaterUnanswerablePrompt')
      }
    }
  }
  try {
    const result = await runProcess(
      {
        ...run,
        args: [...run.args],
        timeoutMs: UPDATER_MAX_MS,
        maxOutputBytes: OUTPUT_BYTES,
        terminationBarrier: true,
        signal: stop.signal,
        // Spawned here, as runProcess would, so its output and exit can be watched as they happen.
        launch: (launchSpec) => {
          if (!valid()) {
            throw new Error('Update deferred')
          }
          const child = spawnProcess(launchSpec)
          if (child.pid !== undefined && child.pid > 0) {
            onStart()
          }
          child.stdout?.on('data', watchOutput('stdout'))
          child.stderr?.on('data', watchOutput('stderr'))
          child.once('exit', () => {
            afterExit = setTimeout(
              () => stopFor('The updater exited but left a process holding its output.'),
              AFTER_EXIT_MS
            )
          })
          return { child, withdrawPendingLaunch: () => {} }
        }
      },
      'tail'
    )
    return {
      ...result,
      output: lineOrder.merge(result.stdout, result.stderr),
      stoppedBecause: result.timedOut
        ? `Stopped after ${UPDATER_MAX_MS / 60_000} minutes without finishing.`
        : stoppedBecause,
      ...(!result.timedOut && stoppedBecauseCode ? { stoppedBecauseCode } : {})
    }
  } finally {
    clearTimeout(afterExit)
  }
}
