import { execFileSync } from 'node:child_process'

export type Runtime = 'node' | 'bun-jit'

export function run(program: string, args: string[]): string {
  return execFileSync(program, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

export function check(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(`FAILED: ${message}`)
  }
  console.log(`[proof +${(performance.now() / 1000).toFixed(1)}s] ok: ${message}`)
}

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

export const commandLine = (pid: number): string =>
  run('/bin/ps', ['-ww', '-o', 'command=', '-p', String(pid)])
/** How far the start time a daemon recorded lies from the kernel's, which must match to own it. */
export const startTimeSkewMs = (pid: number, recordedMs: number): number =>
  Math.abs(recordedMs - Date.parse(run('/bin/ps', ['-o', 'lstart=', '-p', String(pid)])))

export const runtimeOf = (pid: number): Runtime =>
  commandLine(pid).includes('--orca-internal-child') ? 'bun-jit' : 'node'

export function codeIdentity(pid: number): Record<string, string | undefined> {
  const result = execFileSync('/bin/sh', ['-c', `/usr/bin/codesign -d -vv -r- +${pid} 2>&1`], {
    encoding: 'utf8'
  })
  const field = (name: string) => new RegExp(`^${name}[= ](.*)$`, 'm').exec(result)?.[1]
  return {
    executable: field('Executable'),
    identifier: field('Identifier'),
    requirement: field('(?:# )?designated =>')
  }
}

export function memoryMb(pid: number): { footprint: number; rss: number } {
  if (process.env.ORCA_PROOF_NO_SUDO) {
    // `top` prints the physical footprint and needs no password.
    const mem = /(\d+(?:\.\d+)?)([KMG])/.exec(
      run('/usr/bin/top', ['-l', '1', '-pid', String(pid), '-stats', 'mem'])
        .split('\n')
        .at(-1) ?? ''
    )
    const unit: Record<string, number> = { K: 1 / 1024, M: 1, G: 1024 }
    return {
      footprint: mem ? Number(mem[1]) * unit[mem[2]] : Number.NaN,
      rss: Number(run('/bin/ps', ['-o', 'rss=', '-p', String(pid)])) / 1024
    }
  }
  const summary = run('sudo', ['/usr/bin/vmmap', '--summary', String(pid)])
  const match = /^Physical footprint:\s+([\d.]+)([KMG])/m.exec(summary)
  const scale: Record<string, number> = { K: 1 / 1024, M: 1, G: 1024 }
  return {
    footprint: match ? Number(match[1]) * scale[match[2]] : Number.NaN,
    rss: Number(run('/bin/ps', ['-o', 'rss=', '-p', String(pid)])) / 1024
  }
}

export function launchdService(pid: number): string {
  const line = run('/bin/launchctl', ['list'])
    .split('\n')
    .find((row) => row.startsWith(`${pid}\t`))
  return line?.split('\t')[2] ?? ''
}

export const uuidOf = (executable = ''): string =>
  run('/usr/bin/dwarfdump', ['--uuid', executable]).split(' ')[1]

/** Helper bundles LaunchServices knows, by where they sit. */
export function registeredHelpers(): string[] {
  const dump = run('/bin/sh', [
    '-c',
    '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -dump Bundle | grep "^path: .*/Orca Agents.app" || true'
  ])
  return dump
    .split('\n')
    .filter(Boolean)
    .map((line) => (line.includes('/daemon-host/macos/') ? 'daemon copy' : line))
}
