// An older Orca's own service with a terminal, seen by the current app that adopted it.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { getDaemonProvider } from '../../../../src/main/daemon/providers/lifecycle/daemon-provider-state'
import { profile } from './launchd-proof-app'
import { isAlive, launchdService, run } from './macos-process-inspection'

export const OLDER_STATE = 'hang-state-older.json'
/** The shell's own PID, asked in its terminal. */
export async function askShellPid(id: string): Promise<number> {
  const provider = getDaemonProvider()!
  let out = ''
  const off = provider.onData((e) => void (e.id === id && (out += e.data)))
  provider.write(id, 'echo shell-$$-end\r')
  const answer = () => Number(/shell-(\d+)-end/.exec(out)?.[1] ?? 0)
  for (let i = 0; i < 400 && !answer(); i++) {
    await delay(50)
  }
  off()
  return answer()
}
export const nameOf = (pid: number): string =>
  run('/bin/ps', ['axww', '-o', 'pid=,comm='])
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l.startsWith(`${pid} `)) ?? `${pid} gone`
/** RULE.txt, last repeat of B: a service's own query helper, exactly this program and its direct child. It ends after 60 s idle. */
export function isQueryHelper(pid: number, service: number): boolean {
  const line = run('/bin/ps', ['axww', '-o', 'pid=,ppid=,comm='])
    .split('\n')
    .map((l) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l))
    .find((m) => Number(m?.[1]) === pid)
  return Number(line?.[2]) === service && line?.[3]?.split('/').at(-1) === 'orca-process-query'
}
/** Same process, same shells, and its terminal still answers here with what it printed before. */
export async function lookOlder(): Promise<Record<string, unknown>> {
  const path = join(profile.userData, OLDER_STATE)
  if (!existsSync(path)) {
    return { pid: 0 }
  }
  const {
    pid,
    ids,
    shells = [],
    shellPid = 0
  } = JSON.parse(readFileSync(path, 'utf8')) as {
    pid: number
    ids: string[]
    shells?: number[]
    shellPid?: number
  }
  const id = ids[0]!
  let out = ''
  let error: string | null = null
  let reattached = false
  let shellNow = 0
  try {
    const provider = getDaemonProvider()!
    const off = provider.onData((e) => void (e.id === id && (out += e.data)))
    const got = await provider.spawn({ sessionId: id, cols: 80, rows: 24, attachOnly: true })
    reattached = got.isReattach === true
    provider.write(id, 'echo older-$((40+2))\r')
    for (let i = 0; i < 400 && !out.includes('older-42'); i++) {
      await delay(50)
    }
    off()
    shellNow = await askShellPid(id)
  } catch (e) {
    error = String(e).slice(0, 300)
  }
  return {
    pid,
    alive: isAlive(pid),
    job: isAlive(pid) ? launchdService(pid) : null,
    shells: shells.length,
    shellsAlive: shells.filter(isAlive).length,
    shellPid,
    shellNow,
    names: shells.map(nameOf),
    reattached,
    terminal: out.includes('older-42'),
    error
  }
}
