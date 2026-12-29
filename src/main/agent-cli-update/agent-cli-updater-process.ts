// Runs an agent CLI's own updater, stopping one that can never finish without cutting off one that is slow.

import { runProcess, spawnProcess } from '@orca/process-host'
import { createOutputSink } from '@orca/process-host/bounded-output-sink'

// Going quiet is how a download looks, so only this limit stops an updater; it leaves a slow link room.
const UPDATER_MAX_MS = 30 * 60_000
// A child the updater left behind can hold its output open; its exit is what says it finished.
const AFTER_EXIT_MS = 5_000
const OUTPUT_BYTES = 64 * 1024
// OpenCode 1.x, Kilo and MiMo ask this of an install they don't recognise, then wait whatever stdin is.
const UNANSWERABLE_PROMPT = /Install anyways\?/
// Longer than the question, so one split across two chunks is still seen.
const PROMPT_CARRY_CHARS = 32

export type UpdaterRun = Awaited<ReturnType<typeof runProcess>> & {
  /** Combined stdout and stderr in arrival order, capped to the tail. */
  output?: string
  /** Why Orca stopped it, in the words the failure dialog shows; null when it ended on its own. */
  stoppedBecause: string | null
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
  let afterExit: ReturnType<typeof setTimeout> | undefined
  let combined: ReturnType<typeof createOutputSink> | undefined
  const stopFor = (reason: string): void => {
    stoppedBecause ??= reason
    stop.abort()
  }
  const observeOutput = (sink: ReturnType<typeof createOutputSink>) => {
    let tail = ''
    return (chunk: Buffer | string): void => {
      sink.write(chunk)
      const text = tail + chunk.toString()
      tail = text.slice(-PROMPT_CARRY_CHARS)
      if (UNANSWERABLE_PROMPT.test(text)) {
        stopFor(
          "Stopped because the updater asked a question Orca can't answer. Update it the way you installed it, or run the command in a terminal."
        )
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
          if (child.stdout || child.stderr) {
            const sink = createOutputSink(OUTPUT_BYTES, 'tail')
            combined = sink
            child.stdout?.on('data', observeOutput(sink))
            child.stderr?.on('data', observeOutput(sink))
          }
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
      ...(combined
        ? {
            output: combined.text(),
            outputTruncated: result.outputTruncated || combined.truncated()
          }
        : {}),
      stoppedBecause: result.timedOut
        ? `Stopped after ${UPDATER_MAX_MS / 60_000} minutes without finishing.`
        : stoppedBecause
    }
  } finally {
    clearTimeout(afterExit)
  }
}
