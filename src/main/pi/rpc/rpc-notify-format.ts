const MCP_SERVER_STATUS_LINE = /^([^\s:]+):\s+(connected|failed|disconnected|connecting)\b(.*)$/
const STACK_NOISE_LINE =
  /^(?:\|?\s*(?:File\s+"|Traceback\s+\(most recent call last\):|\^+|\+-+|[a-z_]+_stream$|at\s+\S)|\[\d{2}\/\d{2}\/\d{2}\s+\d{2}:\d{2}:\d{2}\]\s+INFO\b|\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}(?:,\d+)?\s+-\s+\S+\s+-\s+INFO\b)/

function cleanDetailLine(raw: string): string {
  return raw
    .trim()
    .replace(/^\|\s*/, '')
    .trim()
}

function summarizeServerError(lines: readonly string[]): string | null {
  const candidates = lines
    .map(cleanDetailLine)
    .filter((line) => line.length > 0 && !STACK_NOISE_LINE.test(line))
  const preferred = candidates
    .toReversed()
    .find(
      (line) =>
        line !== 'MCP connection closed' && !/^(?:raise\s+|sys\.exit\(|_client\s*=)/.test(line)
    )
  return preferred ?? candidates.at(-1) ?? null
}

/** Collapse raw Python/Node stack traces in Pi `/mcp` status notifications into a 1-line reason per server. */
export function formatPiNotifyMessage(message: string): string {
  const lines = message.split('\n')
  const serverCount = lines.filter((line) => MCP_SERVER_STATUS_LINE.test(line)).length
  if (serverCount < 2) {
    return message
  }
  const output: string[] = []
  let currentHeader: string | null = null
  let currentDetails: string[] = []
  const flush = (): void => {
    if (currentHeader === null) {
      return
    }
    if (currentDetails.length === 0) {
      output.push(currentHeader)
    } else {
      const reason = summarizeServerError(currentDetails)
      output.push(reason ? `${currentHeader} — ${reason}` : currentHeader)
    }
    currentHeader = null
    currentDetails = []
  }
  for (const line of lines) {
    if (MCP_SERVER_STATUS_LINE.test(line)) {
      flush()
      currentHeader = line.trim()
    } else if (currentHeader !== null && /^\s+/.test(line)) {
      currentDetails.push(line)
    } else {
      flush()
      output.push(line)
    }
  }
  flush()
  return output.join('\n')
}
