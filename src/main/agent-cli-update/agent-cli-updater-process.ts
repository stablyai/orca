// Runs an agent CLI's own updater, stopping one that can never finish without cutting off one that is slow.

import { StringDecoder } from 'node:string_decoder'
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

type OutputStreamName = 'stdout' | 'stderr'

export type UpdaterRun = Awaited<ReturnType<typeof runProcess>> & {
  /** Combined stdout and stderr in arrival order, capped to the tail. */
  output?: string
  /** Why Orca stopped it, in the words the failure dialog shows; null when it ended on its own. */
  stoppedBecause: string | null
}

function createCombinedOutputObserver(
  sink: ReturnType<typeof createOutputSink>,
  onUnanswerablePrompt: () => void
): {
  attach: (stream: OutputStreamName, readable: NodeJS.ReadableStream | null) => void
  flush: () => void
} {
  let lastStream: OutputStreamName | null = null
  let endedWithNewline = true
  const flushers: (() => void)[] = []

  const append = (stream: OutputStreamName, decoded: string): void => {
    if (lastStream !== null && lastStream !== stream && !endedWithNewline) {
      sink.write('\n')
    }
    sink.write(decoded)
    lastStream = stream
    endedWithNewline = decoded.endsWith('\n')
  }

  return {
    attach(stream, readable) {
      if (!readable) {
        return
      }
      const decoder = new StringDecoder('utf8')
      let tail = ''
      const observe = (decoded: string): void => {
        if (decoded.length === 0) {
          return
        }
        append(stream, decoded)
        const text = tail + decoded
        tail = text.slice(-PROMPT_CARRY_CHARS)
        if (UNANSWERABLE_PROMPT.test(text)) {
          onUnanswerablePrompt()
        }
      }
      const flush = (): void => {
        observe(decoder.end())
      }
      flushers.push(flush)
      readable.on('data', (chunk: Buffer | string) => {
        observe(Buffer.isBuffer(chunk) ? decoder.write(chunk) : chunk)
      })
      readable.once('end', flush)
    },
    flush() {
      for (const flushStream of flushers) {
        flushStream()
      }
    }
  }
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
  let flushCombined: (() => void) | undefined
  const stopFor = (reason: string): void => {
    stoppedBecause ??= reason
    stop.abort()
  }
  const stopForPrompt = (): void => {
    stopFor(
      "Stopped because the updater asked a question Orca can't answer. Update it the way you installed it, or run the command in a terminal."
    )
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
            const observer = createCombinedOutputObserver(sink, stopForPrompt)
            observer.attach('stdout', child.stdout)
            observer.attach('stderr', child.stderr)
            flushCombined = observer.flush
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
    flushCombined?.()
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
