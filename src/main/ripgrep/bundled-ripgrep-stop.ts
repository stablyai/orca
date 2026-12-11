import { killSpawnedRipgrepProcess } from '../../shared/ripgrep/ripgrep-process-availability'
import type { ChildProcess } from 'node:child_process'

const stoppingChildren = new WeakSet<ChildProcess>()

export function stopBundledRipgrep(child: ChildProcess): void {
  if (stoppingChildren.has(child)) {
    return
  }
  stoppingChildren.add(child)
  killSpawnedRipgrepProcess(child)
}
