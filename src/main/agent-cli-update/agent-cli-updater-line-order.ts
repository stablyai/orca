// Merges the kept stdout and stderr of an updater by when each line arrived, so no line is joined, split or dropped.

type StreamLines = { finishedAt: number[]; lastWriteAt: number }

function linesWithTimes(text: string, { finishedAt, lastWriteAt }: StreamLines) {
  const lines = text.split('\n')
  const times = [...finishedAt, lastWriteAt]
  // The kept text is a tail, so its lines match the latest times.
  const dropped = times.length - lines.length
  const timed = lines.map((line, index) => ({ line, at: times[index + dropped] }))
  return text.endsWith('\n') ? timed.slice(0, -1) : timed
}

/** `maxBytes` is what is kept of each stream, and so the most lines it can hold. */
export function createUpdaterLineOrder(maxBytes: number) {
  let writes = 0
  const streams: Record<'stdout' | 'stderr', StreamLines> = {
    stdout: { finishedAt: [], lastWriteAt: 0 },
    stderr: { finishedAt: [], lastWriteAt: 0 }
  }
  return {
    note(stream: 'stdout' | 'stderr', chunk: Buffer | string): void {
      const lines = streams[stream]
      lines.lastWriteAt = ++writes
      for (let at = chunk.indexOf('\n'); at !== -1; at = chunk.indexOf('\n', at + 1)) {
        lines.finishedAt.push(writes)
      }
      if (lines.finishedAt.length > maxBytes * 2) {
        lines.finishedAt = lines.finishedAt.slice(-maxBytes)
      }
    },
    merge(stdout: string, stderr: string): string {
      return [...linesWithTimes(stdout, streams.stdout), ...linesWithTimes(stderr, streams.stderr)]
        .sort((a, b) => a.at - b.at)
        .map(({ line }) => line)
        .join('\n')
    }
  }
}
