import { hangLabel, hangModule, type HangStack } from './hang-stacks'
import type { RendererHangRecord } from './renderer-hang-records'

export function reduceRendererHangStack(raw: unknown): {
  frames: HangStack['frames']
  status: RendererHangRecord['status']
  truncated: boolean
} {
  if (typeof raw !== 'string' || !raw) {
    return { frames: [], status: 'unavailable', truncated: false }
  }
  if (raw === 'Website owner has not opted in for JS call stacks in crash reports.') {
    return { frames: [], status: 'policy-missing', truncated: false }
  }
  const ingress = Buffer.from(raw.slice(0, 16 * 1024))
    .subarray(0, 16 * 1024)
    .toString('utf8')
  const truncated = ingress.length !== raw.length
  const lines = ingress.split('\n')
  if (truncated) {
    lines.pop()
  }
  const frames: HangStack['frames'] = []
  for (const line of lines.slice(0, 128)) {
    if (line.length > 512) {
      continue
    }
    const match = /^\s*at (?:(.+?) )?\(?(.*?):(\d+):(\d+)\)?\s*$/.exec(line)
    if (!match) {
      continue
    }
    const lineNumber = Number(match[3])
    const column = Number(match[4])
    if (!Number.isSafeInteger(lineNumber) || !Number.isSafeInteger(column)) {
      continue
    }
    frames.push({
      name: hangLabel(match[1] || '(anonymous)'),
      module: hangModule(match[2]),
      line: lineNumber,
      column
    })
    if (frames.length === 8) {
      break
    }
  }
  return { frames, status: frames.length ? 'captured' : 'unavailable', truncated }
}
