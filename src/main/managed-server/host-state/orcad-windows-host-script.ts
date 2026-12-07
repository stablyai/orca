// A content-addressed Node script avoids cmd/PowerShell quoting and EDR-scored encoded execution; base64 replies survive console code pages.
import { createHash } from 'node:crypto'
import {
  ORCAD_LAUNCHER_FILENAME,
  ORCAD_SERVER_ENTRY_FILENAME,
  ORCAD_NODE_RUNTIME_DIR_PREFIX,
  ORCAD_NODE_RUNTIME_MARKER_FILENAME,
  ORCAD_NODE_RUNTIME_WINDOWS_EXECUTABLE,
  ORCAD_RUNTIMES_DIRNAME,
  ORCAD_WINDOWS_PROCESS_TREE_FILENAME
} from '../../../shared/remote-runtime/orcad-distribution/orcad-artifacts'
import { ORCAD_BUILD_HASH_FILENAME } from '../../../shared/remote-runtime/orcad-distribution/orcad-build-identity'
import { ORCAD_STANDALONE_WINDOWS_EXECUTABLE } from '../../../shared/remote-runtime/orcad-distribution/orcad-standalone-executable'
import {
  ORCAD_STOP_REQUEST_FILENAME,
  ORCAD_STOP_REQUESTS_CAPABILITY
} from '../../../shared/remote-runtime/orcad-lifecycle/orcad-stop-request'
import { ORCAD_STDIO_BRIDGE_FUNCTION } from '../lifecycle/orcad-stdio-bridge-script'
import {
  ORCAD_WINDOWS_FENCE_PRELUDE,
  ORCAD_WINDOWS_HOST_FENCE_OPS
} from './orcad-windows-host-fence-ops'
import {
  ORCAD_WINDOWS_HOST_STATE_OPS,
  type OrcadWindowsHostStateOp
} from './orcad-windows-host-state-ops'
import {
  ORCAD_READINESS_FILENAME,
  ORCAD_READINESS_MAX_BYTES,
  ORCAD_WINDOWS_PROCESS_FILENAME
} from '../install/orcad-remote-host-support'

export const ORCAD_RECORD_ABSENT_MARKER = '__ORCAD_RECORD_ABSENT__'
export const ORCAD_RECORD_PRESENT_MARKER = '__ORCAD_RECORD_PRESENT__'
export const ORCAD_BUILD_HASH_MARKER = '__ORCAD_BUILD_HASH__'
export const ORCAD_WINDOWS_READINESS_MARKER = '__ORCAD_READINESS__'
export const ORCAD_WINDOWS_RUNTIME_MARKER = '__ORCAD_RUNTIME__'
export const ORCAD_WINDOWS_ENTRY_MARKER = '__ORCAD_ENTRY__'
export const ORCAD_WINDOWS_LIVENESS_MANY_MARKER = '__ORCAD_LIVENESS__'
export const ORCAD_WINDOWS_LOG_TAIL_MARKER = '__ORCAD_LOG_TAIL__'
export const ORCAD_WINDOWS_RUNTIME_MISSING_EXIT = 78
export const ORCAD_WINDOWS_RECORD_UNREADABLE_EXIT = 65

export type OrcadWindowsHostOp =
  | 'liveness'
  | 'liveness-many'
  | 'stop'
  | 'readiness-wait'
  | 'log-tail'
  | 'build-hash'
  | 'record-read'
  | 'record-publish'
  | 'slot-runtime'
  | 'remove-file'
  | 'remove-tree'
  | 'fence-check'
  | 'fence-release'
  | 'fence-exited-owner'
  | 'script-present'
  | 'script-install'
  | 'stdio-bridge'
  | OrcadWindowsHostStateOp

const text = JSON.stringify
export const ORCAD_WINDOWS_HOST_SCRIPT_PRESENT = 'ORCAD_HOST_SCRIPT_PRESENT'

export const ORCAD_WINDOWS_HOST_SCRIPT = `'use strict'
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')

${ORCAD_WINDOWS_FENCE_PRELUDE}
const [op, ...args] = fencedArgv(process.argv.slice(2))
const answer = (value) => process.stdout.write(value, () => process.exit(0))
const encoded = (marker, buffer) => answer(marker + ' ' + buffer.toString('base64') + '\\n')

// A missing or unreadable file is "nothing yet", as POSIX \`head ... || true\` reads it.
function readHead(file, cap) {
  let fd
  try { fd = fs.openSync(file, 'r') } catch { return Buffer.alloc(0) }
  try {
    const buffer = Buffer.alloc(cap + 1)
    return buffer.subarray(0, fs.readSync(fd, buffer, 0, cap + 1, 0))
  } catch { return Buffer.alloc(0) } finally { fs.closeSync(fd) }
}

function orcadRecord(dir, filename) {
  let record
  try { record = JSON.parse(fs.readFileSync(path.join(dir, filename || ${text(ORCAD_WINDOWS_PROCESS_FILENAME)}), 'utf8')) } catch { return null }
  return record && Number.isSafeInteger(record.pid) && record.pid > 0 ? record : null
}

// A PID alone is no identity on Windows: it must run AND carry the recorded creation time.
function orcadState(dir, record) {
  // ESRCH is the only proof of absence; EPERM means some process holds the PID.
  try { process.kill(record.pid, 0) } catch (error) { return error.code === 'ESRCH' ? 'dead' : 'unknown' }
  if (typeof record.creationTimeMs !== 'number') return 'unknown'
  let created
  try { created = require(path.join(dir, ${text(ORCAD_WINDOWS_PROCESS_TREE_FILENAME)})).getProcessCreationTime(record.pid) } catch { return 'unknown' }
  if (typeof created !== 'number') return 'unknown'
  return created === record.creationTimeMs ? 'alive' : 'dead'
}

function readiness(dir, filename) {
  const buffer = readHead(path.join(dir, filename || ${text(ORCAD_READINESS_FILENAME)}), ${ORCAD_READINESS_MAX_BYTES})
  if (buffer.length > ${ORCAD_READINESS_MAX_BYTES}) return null
  const line = buffer.toString('utf8').split('\\n').find((candidate) => candidate.trim().startsWith('{'))
  try { return line ? JSON.parse(line) : null } catch { return null }
}

// A launch creates the readiness file first, so a slot with neither it nor a process record
// never launched: like DEAD, that is proven exit (GC may remove it, a wake may start it).
function livenessWord(dir) {
  const launched = [${text(ORCAD_WINDOWS_PROCESS_FILENAME)}, ${text(ORCAD_READINESS_FILENAME)}]
  if (!launched.some((name) => fs.existsSync(path.join(dir, name)))) {
    return ${text('NEVER_LAUNCHED')}
  }
  const record = orcadRecord(dir)
  const state = record ? orcadState(dir, record) : 'unknown'
  return state === 'alive' ? 'LIVE' : state === 'dead' ? 'DEAD' : 'UNKNOWN'
}

const ops = {
  liveness(dir) {
    answer(livenessWord(dir))
  },

  // One process for a whole GC pass: a node.exe per version dir is the burst EDR scores.
  'liveness-many'(...dirs) {
    const states = dirs.map(livenessWord)
    answer(${text(`${ORCAD_WINDOWS_LIVENESS_MANY_MARKER} `)} + states.join(',') + '\\n')
  },

  // Never a signal: on Windows that is TerminateProcess, which skips the durable shutdown.
  stop(dir, waitArg, launchedArg, stagedProcName, stagedReadinessName) {
    const stagedPath = launchedArg === '1' && stagedProcName ? path.join(dir, stagedProcName) : null
    const usingStaged = Boolean(stagedPath && fs.existsSync(stagedPath))
    const record = usingStaged ? orcadRecord(dir, stagedProcName) : orcadRecord(dir)
    if (!record) return answer(usingStaged ? 'UNKNOWN' : 'NO_PID')
    const ready = usingStaged ? (stagedReadinessName ? readiness(dir, stagedReadinessName) : null) : readiness(dir)
    if (ready && ready.type === 'orca_server_ready') {
      const health = ready.health || {}
      // The readiness PID must corroborate the launcher's, so a reused PID is never addressed.
      if (health.pid !== record.pid) return answer('UNKNOWN')
      if (health.stopRequests !== ${ORCAD_STOP_REQUESTS_CAPABILITY}) return answer('UNSUPPORTED')
    } else if (launchedArg !== '1') return answer('UNKNOWN')
    const cleanupStaged = () => { if (usingStaged) { try { fs.unlinkSync(stagedPath) } catch {} } if (launchedArg === '1' && stagedReadinessName) { try { fs.unlinkSync(path.join(dir, stagedReadinessName)) } catch {} } }
    // A just-launched candidate's listener consumes a request written before it started.
    const first = orcadState(dir, record)
    if (first === 'dead') { cleanupStaged(); return answer('ALREADY_EXITED') }
    if (first !== 'alive') return answer('UNKNOWN')
    try { fs.writeFileSync(path.join(dir, ${text(ORCAD_STOP_REQUEST_FILENAME)}), '', { mode: 0o600 }) } catch { return answer('SIGNAL_FAILED') }
    process.stdout.write('SIGNALED\\n')
    const end = Date.now() + Number(waitArg) * 1000, tick = () => {
      const state = orcadState(dir, record)
      if (state === 'dead') { cleanupStaged(); return answer('STOPPED') }
      if (Date.now() >= end) return answer(state === 'alive' ? 'STILL_RUNNING' : 'UNKNOWN')
      setTimeout(tick, 250)
    }
    tick()
  },

  // Settles on a finished line or an oversized file; both are final for the client's parser.
  'readiness-wait'(file, capArg, waitArg, targetReadiness, stagedProc, targetProc) {
    const cap = Number(capArg), end = Date.now() + Number(waitArg) * 1000, tick = () => {
      const buffer = readHead(file, cap)
      if (buffer.includes(10) || buffer.length > cap || Date.now() >= end) {
        if (targetReadiness && buffer.includes(10) && buffer.length <= cap && buffer.toString('utf8').includes('"orca_server_ready"')) {
          if (stagedProc && targetProc) { if (fs.existsSync(stagedProc)) renameWithRetry(stagedProc, targetProc); else if (!fs.existsSync(targetProc)) throw new Error('missing staged process record') }
          const tmp = targetReadiness + '.tmp.' + process.pid
          try { fs.writeFileSync(tmp, buffer); renameWithRetry(tmp, targetReadiness) } catch (error) { try { fs.unlinkSync(tmp) } catch {} throw error }
        }
        return encoded(${text(ORCAD_WINDOWS_READINESS_MARKER)}, buffer)
      }
      setTimeout(tick, 200)
    }
    tick()
  },

  // The last bytes of a log, as POSIX \`tail -c\` reads them; a missing log is empty.
  'log-tail'(file, capArg) {
    const cap = Number(capArg)
    let fd
    try { fd = fs.openSync(file, 'r') } catch { return encoded(${text(ORCAD_WINDOWS_LOG_TAIL_MARKER)}, Buffer.alloc(0)) }
    let buffer = Buffer.alloc(0)
    try {
      const size = fs.fstatSync(fd).size
      const length = Math.min(cap, size)
      buffer = Buffer.alloc(length)
      buffer = buffer.subarray(0, fs.readSync(fd, buffer, 0, length, size - length))
    } catch { buffer = Buffer.alloc(0) } finally { fs.closeSync(fd) }
    encoded(${text(ORCAD_WINDOWS_LOG_TAIL_MARKER)}, buffer)
  },

  'build-hash'(file) {
    let targetFile = file
    if (path.basename(file) === ${text(ORCAD_LAUNCHER_FILENAME)}) {
      const standalone = path.join(path.dirname(file), ${text(ORCAD_STANDALONE_WINDOWS_EXECUTABLE)})
      if (fs.existsSync(standalone)) {
        try {
          const pre = fs.readFileSync(path.join(path.dirname(file), ${text(ORCAD_BUILD_HASH_FILENAME)}), 'utf8').trim().toLowerCase()
          if (/^[0-9a-f]{16}$/.test(pre)) return answer(${text(`${ORCAD_BUILD_HASH_MARKER} `)} + pre + '\\n')
        } catch {}
        targetFile = standalone
      }
    }
    const hash = crypto.createHash('sha256')
    const buf = Buffer.allocUnsafe(65536)
    const fd = fs.openSync(targetFile, 'r')
    try {
      let n
      while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
        hash.update(n === buf.length ? buf : buf.subarray(0, n))
      }
    } finally { fs.closeSync(fd) }
    answer(${text(`${ORCAD_BUILD_HASH_MARKER} `)} + hash.digest('hex').slice(0, 16) + '\\n')
  },

  'record-read'(file, maxArg) {
    const max = Number(maxArg)
    let stats
    try { stats = fs.lstatSync(file) } catch (error) {
      if (error.code === 'ENOENT') return answer(${text(`${ORCAD_RECORD_ABSENT_MARKER}\n`)})
      process.exit(${ORCAD_WINDOWS_RECORD_UNREADABLE_EXIT})
    }
    if (!stats.isFile() || stats.size > max) process.exit(${ORCAD_WINDOWS_RECORD_UNREADABLE_EXIT})
    const fd = fs.openSync(file, 'r')
    let buffer = Buffer.alloc(max + 1)
    try { buffer = buffer.subarray(0, fs.readSync(fd, buffer, 0, max + 1, 0)) } finally { fs.closeSync(fd) }
    if (buffer.length > max) process.exit(${ORCAD_WINDOWS_RECORD_UNREADABLE_EXIT})
    encoded(${text(ORCAD_RECORD_PRESENT_MARKER)}, buffer)
  },

  // Antivirus holding the record open shows up as EPERM/EACCES/EBUSY; retry briefly.
  'record-publish'(staged, file) {
    const fd = fs.openSync(staged, 'r+')
    try { fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
    const delays = [50, 100, 150, 200, 250]
    let attempt = 0
    const publish = () => {
      try { fs.renameSync(staged, file) } catch (error) {
        if (['EPERM', 'EACCES', 'EBUSY'].includes(error.code) && attempt < delays.length) {
          setTimeout(publish, delays[attempt++])
          return
        }
        throw error
      }
      answer('')
    }
    publish()
  },

  // Loading at all proves this content-addressed file is whole.
  'script-present'() {
    answer(${text(ORCAD_WINDOWS_HOST_SCRIPT_PRESENT)})
  },

  // Run from its own partial upload: moves itself over the script path. A concurrent writer
  // may already have put identical bytes there, so only a missing result is a failure.
  'script-install'(target) {
    try { fs.renameSync(__filename, target) } catch {}
    fs.rmSync(__filename, { force: true })
    answer(fs.existsSync(target) ? ${text(ORCAD_WINDOWS_HOST_SCRIPT_PRESENT)} : '')
  },

  'remove-file'(file) {
    try { fs.unlinkSync(file) } catch (error) { if (error.code !== 'ENOENT') throw error }
    answer('')
  },

  'remove-tree'(target) {
    fs.rmSync(target, { recursive: true, force: true, maxRetries: 5 })
    answer('')
  },

  // The standalone orcad.exe or node.exe a slot's marker names; with clear-stop-request, also drops a stale request.
  'slot-runtime'(slotDir, mode) {
    const standalone = path.join(slotDir, ${text(ORCAD_STANDALONE_WINDOWS_EXECUTABLE)})
    let runtime
    let entry
    let isStandalone = false
    try { isStandalone = fs.statSync(standalone).isFile() } catch {}
    if (isStandalone) {
      runtime = standalone
      entry = ''
    } else {
      let sha
      try { sha = fs.readFileSync(path.join(slotDir, ${text(ORCAD_NODE_RUNTIME_MARKER_FILENAME)}), 'utf8').trim() } catch { process.exit(${ORCAD_WINDOWS_RUNTIME_MISSING_EXIT}) }
      // The digest becomes a path segment, so only a bare sha256 may reach it.
      if (!/^[0-9a-f]{64}$/.test(sha)) process.exit(${ORCAD_WINDOWS_RUNTIME_MISSING_EXIT})
      runtime = path.join(path.dirname(slotDir), ${text(ORCAD_RUNTIMES_DIRNAME)}, ${text(ORCAD_NODE_RUNTIME_DIR_PREFIX)} + sha, ${text(ORCAD_NODE_RUNTIME_WINDOWS_EXECUTABLE)})
      try { if (!fs.statSync(runtime).isFile()) process.exit(${ORCAD_WINDOWS_RUNTIME_MISSING_EXIT}) } catch { process.exit(${ORCAD_WINDOWS_RUNTIME_MISSING_EXIT}) }
      const server = path.join(slotDir, ${text(ORCAD_SERVER_ENTRY_FILENAME)})
      entry = fs.existsSync(server) ? server : path.join(slotDir, ${text(ORCAD_LAUNCHER_FILENAME)})
    }
    if (mode === 'clear-stop-request') {
      try { fs.unlinkSync(path.join(slotDir, ${text(ORCAD_STOP_REQUEST_FILENAME)})) } catch (error) { if (error.code !== 'ENOENT') process.exit(1) }
    }
    answer([
      [${text(ORCAD_WINDOWS_RUNTIME_MARKER)}, Buffer.from(runtime, 'utf8').toString('base64')].join(' '),
      [${text(ORCAD_WINDOWS_ENTRY_MARKER)}, Buffer.from(entry, 'utf8').toString('base64')].join(' '),
      ''
    ].join('\\n'))
  },

  // Never exits on its own: it lives as long as the client's exec channel or orcad's socket.
  'stdio-bridge'(portArg) {
    orcadStdioBridge(Number(portArg), 'base64')
  }
}

${ORCAD_STDIO_BRIDGE_FUNCTION}

${ORCAD_WINDOWS_HOST_STATE_OPS}
${ORCAD_WINDOWS_HOST_FENCE_OPS}
const run = Object.hasOwn(ops, op) ? ops[op] : null
if (!run) {
  process.stderr.write('unknown orcad host op: ' + String(op) + '\\n')
  process.exit(64)
}
run(...args)
`

export const ORCAD_WINDOWS_HOST_SCRIPT_FILENAME = `orcad-host-script-${createHash('sha256')
  .update(ORCAD_WINDOWS_HOST_SCRIPT)
  .digest('hex')
  .slice(0, 16)}.js`
