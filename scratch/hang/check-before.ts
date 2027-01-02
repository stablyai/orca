/** Finds a server that hangs before it published its port, so there is no port to ask it at. */
import { quotePosixShell } from '#shared/shell/launch/shell-argument-quoting'
import { execCommand } from '../../src/main/ssh/remote-exec/remote-exec-command'
import { joinRemotePath } from '../../src/main/ssh/remote-host/ssh-remote-platform'
import type { OrcadSlotOptions } from '../../src/main/managed-server/activation/orcad-recovery-slot'
import type { OrcadSlotProcess } from '../../src/main/managed-server/install/launch/orcad-never-ready-process'
import {
  ORCAD_PID_FILENAME,
  ORCAD_READINESS_FILENAME
} from '../../src/main/managed-server/install/orcad-remote-host-support'
import { orcadNodeSlotRuntimeCommand } from '../../src/main/managed-server/install/orcad-remote-runtime'

// Looks, not elapsed time: a host that slept through the watch showed nothing.
const LOOKS = 24
const LOOK_EVERY_MS = 5_000
/** Less than 1% of one core over the watch; a start that is still working uses far more. */
const IDLE_CPU_TICKS = 100
/** The server's own lock refresh wakes its event loop: 96 bytes of wchar once a minute on Bun 1.5.0, even in a hang. */
const REFRESH_LOOKS = 3
/** Room for the refresh and an idle Node child (about 120 bytes per watch). A healthy server's terminal daemon added 794, so a hang after it started may be missed. */
const IDLE_WRITE_BYTES = 512

/** Null unless it stayed idle for the whole watch, but for its lock refresh: a long data upgrade must never be cut off. */
export async function findHungUnpublishedServer(
  options: OrcadSlotOptions,
  serverDir: string,
  nodeDir: string,
  minAgeSeconds: number
): Promise<OrcadSlotProcess | null> {
  const script = [
    `const fs = require('node:fs'); const read = (path) => fs.readFileSync(path, 'utf8');`,
    `const done = (word) => { console.log(word); process.exit(0); };`,
    `const stat = (path) => read(path + '/stat').replace(/^.*[)] /su, '').split(' ');`,
    `const pid = read(process.argv[1]).trim(); const started = stat('/proc/' + pid)[19];`,
    `const unpublished = () => { try { return !read(process.argv[2]).includes('orca_server_ready'); } catch (error) { return error.code === 'ENOENT'; } };`,
    `const same = () => { const now = stat('/proc/' + pid); return now[19] === started && !'TtZX'.includes(now[0]) && Number(read('/proc/uptime').split(' ')[0]) - started / 100 >= ${minAgeSeconds}; };`,
    `const seen = (dir) => fs.readdirSync(dir).filter((name) => Number(name) > 0).flatMap((id) => { try { return [[id, stat(dir + '/' + id)]]; } catch { return []; } });`,
    // Children too: the start may be waiting for one that does the work.
    `const family = () => { const all = seen('/proc'); const ids = new Set([pid]); for (let size = 0; size !== ids.size;) { size = ids.size; for (const [id, now] of all) if (ids.has(now[1])) ids.add(id); } return all.filter(([id]) => ids.has(id)); };`,
    // Threads too: a start waiting for a slow disk or an overloaded host uses no CPU, and its main thread only looks asleep.
    `const waits = (id) => { try { return seen('/proc/' + id + '/task').some(([, now]) => 'DR'.includes(now[0])); } catch { return false; } };`,
    // Per process, increases only: one that ends takes its count with it and would hide later work.
    `const meter = (count) => { let sum = 0; let last; return (group) => { const next = new Map(group.map(([id, now]) => [id + ' ' + now[19], count(id, now)]));`,
    `if (last) for (const [key, value] of next) sum += Math.max(0, value - (last.get(key) ?? 0)); last = next; return sum; }; };`,
    `const cpu = meter((id, now) => Number(now[11]) + Number(now[12]) + Number(now[13]) + Number(now[14]));`,
    // Both: wchar misses mapped files and io_uring, write_bytes misses network and Windows folders. Unreadable throws, so the server stays.
    `const io = (field) => meter((id) => Number(read('/proc/' + id + '/io').split('\\n' + field + ': ')[1].split('\\n')[0]));`,
    `const stored = io('write_bytes'); const called = io('wchar'); const calledByServer = io('wchar'); let calledBefore = 0; let calledLooks = 0;`,
    `const writes = (group) => { const own = calledByServer(group.filter(([id]) => id === pid)); if (own > calledBefore) calledLooks += 1; calledBefore = own;`,
    `return stored(group) > 0 || called(group) >= ${IDLE_WRITE_BYTES} || calledLooks > ${REFRESH_LOOKS}; };`,
    `let looks = 0; const look = () => { try { const group = family();`,
    `if (!unpublished() || !same() || cpu(group) >= ${IDLE_CPU_TICKS} || writes(group) || group.some(([id]) => waits(id))) return done('OTHER');`,
    `if (++looks > ${LOOKS}) return done('HUNG ' + pid + ' ' + started); setTimeout(look, ${LOOK_EVERY_MS}); } catch { done('OTHER'); } };`,
    `look();`
  ].join(' ')
  const files = [ORCAD_PID_FILENAME, ORCAD_READINESS_FILENAME]
    .map((name) => quotePosixShell(joinRemotePath(options.host, serverDir, name)))
    .join(' ')
  const output = await execCommand(
    options.conn,
    `${orcadNodeSlotRuntimeCommand(options.host, nodeDir)}"$orcad_runtime" -e ${quotePosixShell(script)} ${files}`,
    { signal: options.signal, timeoutMs: LOOKS * LOOK_EVERY_MS + 45_000 }
  )
  const hung = /^HUNG (\d+) (\d+)$/u.exec(output.trim())
  return hung?.[1] && hung[2] ? { pid: Number(hung[1]), startedAt: hung[2] } : null
}
