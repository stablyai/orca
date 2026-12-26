// The orca container's fence: orca may run only while the lease file the supervisor rewrites every 500 ms names this
// term with time left. `check` refuses a start without one; `watch` SIGKILLs orca's process group once it lapses.
// Usage: node lease-fence.mjs check <lease file> <epoch>
//        node lease-fence.mjs watch <lease file> <epoch> <pid>
import { readFileSync } from 'node:fs'
import { EXIT_SELF_FENCE } from './config.mjs'

const POLL_MS = 200

/** Why the lease no longer covers `epoch` now, or undefined while it does. */
function leaseLapsed(text, epoch, nowMs) {
  let lease
  try {
    lease = JSON.parse(text)
  } catch {
    return 'lease file unreadable'
  }
  if (lease?.epoch !== epoch) {
    return `lease file names term ${lease?.epoch}, not ${epoch}`
  }
  if (!(Number(lease.renewDeadlineUnixMs) > nowMs)) {
    return 'renew deadline passed'
  }
  return undefined
}

function lapsed(file, epoch) {
  let text
  try {
    text = readFileSync(file, 'utf8')
  } catch (error) {
    return `lease file missing (${error.code ?? error.message})`
  }
  return leaseLapsed(text, epoch, Date.now())
}

function killGroup(pid) {
  for (const target of [-pid, pid]) {
    try {
      process.kill(target, 'SIGKILL')
    } catch {
      // Already gone, or not a group leader.
    }
  }
}

function main([mode, file, rawEpoch, rawPid]) {
  const epoch = Number(rawEpoch)
  if (mode === 'check') {
    const why = lapsed(file, epoch)
    if (why) {
      console.error(`orca-replica: refusing to start orca for term ${epoch}: ${why}`)
      process.exit(EXIT_SELF_FENCE)
    }
    return
  }
  const pid = Number(rawPid)
  setInterval(() => {
    const why = lapsed(file, epoch)
    if (why) {
      console.error(`orca-replica: FENCE term ${epoch}: ${why}; killing orca`)
      killGroup(pid)
      process.exit(EXIT_SELF_FENCE)
    }
  }, POLL_MS)
}

main(process.argv.slice(2))
