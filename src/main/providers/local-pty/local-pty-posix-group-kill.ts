import type * as pty from 'node-pty'
import { forceKillPosixPtyProcessGroups } from '../../pty/process-retirement/posix-pty-process-groups'
import { hangUpPosixPtyRoot } from '../../pty/process-retirement/posix-pty-root-hangup'
import { PendingPtyGroupSweep } from '../../pty/process-retirement/pending-pty-group-sweep'
import { ptyPhysicalExits, ptyProcesses } from './local-pty-provider-state'

const groupSweeps = new WeakMap<pty.IPty, PendingPtyGroupSweep>()

export function groupSweepFor(proc: pty.IPty): PendingPtyGroupSweep {
  let sweep = groupSweeps.get(proc)
  if (!sweep) {
    sweep = new PendingPtyGroupSweep()
    groupSweeps.set(proc, sweep)
  }
  return sweep
}

function forceKillOwnedGroups(id: string, proc: pty.IPty): Promise<void> {
  return forceKillPosixPtyProcessGroups(proc.pid, () => proc.kill('SIGKILL'), {
    ownsRoot: () => ptyProcesses.get(id) === proc
  })
}

export function forceKillPosixGroup(id: string, proc: pty.IPty): Promise<void> {
  return groupSweepFor(proc).track(forceKillOwnedGroups(id, proc))
}

export function hangUpThenForceKillPosixGroup(id: string, proc: pty.IPty): Promise<void> {
  return groupSweepFor(proc).track(hangUpThenForceKill(id, proc))
}

async function hangUpThenForceKill(id: string, proc: pty.IPty): Promise<void> {
  const ownsRoot = (): boolean => ptyProcesses.get(id) === proc
  const rootExit = ptyPhysicalExits.get(id)?.exitedPromise ?? Promise.resolve()
  await hangUpPosixPtyRoot(proc.pid, () => proc.kill('SIGHUP'), ownsRoot, rootExit)
  if (ownsRoot()) {
    await forceKillOwnedGroups(id, proc)
  }
}
