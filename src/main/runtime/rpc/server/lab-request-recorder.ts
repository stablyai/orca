import { appendFile, existsSync } from 'node:fs'

const FILE = '/tmp/orca-mem/requests.log'
const on = existsSync('/tmp/orca-mem')
let lines: string[] = []

/** LAB ONLY: when each client message arrived and settled, by method; never its content. */
export function recordLabMessage(kind: string, name: string, startedAt = 0): void {
  if (!on) {
    return
  }
  const now = performance.timeOrigin + performance.now()
  lines.push(`${now.toFixed(2)} ${kind} ${name} ${startedAt ? (now - startedAt).toFixed(2) : '-'}`)
  if (lines.length === 1) {
    setTimeout(() => {
      appendFile(FILE, `${lines.join('\n')}\n`, () => {})
      lines = []
    }, 1000).unref()
  }
}

export function labMethod(plaintext: string): string {
  return /"method":"([\w.-]+)"/.exec(plaintext)?.[1] ?? 'unknown'
}
