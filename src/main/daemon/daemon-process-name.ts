import { writeFileSync } from 'node:fs'
import { DAEMON_COMMAND_NAME } from '../../shared/app-lifecycle/identity/product-identity'

export function setDaemonProcessName(): void {
  if (process.platform !== 'linux') {
    return
  }
  try {
    // process.title overwrites argv, which daemon adoption and recovery use as identity evidence.
    writeFileSync('/proc/self/comm', DAEMON_COMMAND_NAME)
  } catch {
    // Naming must not prevent terminals starting when procfs is unavailable or read-only.
  }
}
