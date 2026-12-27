/** Sends a slot as its compressed download and lets the host's own Node unpack it, so nothing extra is written there. */
import { createReadStream } from 'node:fs'
import { Readable } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import type { PackedOrcadSlot } from '../../orcad/bun-linux-server/bun-linux-server-delivery'
import { execCommand } from '../../ssh/remote-exec/remote-exec-command'
import type { RemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import type { OrcadHostTransport } from './orcad-host-transport'
import { orcadNodeSlotRuntimeCommand } from './orcad-remote-runtime'

const UPLOAD_TIMEOUT_MS = 60 * 60_000
const CHUNK_BYTES = 64 * 1024
const UNPACKED = 'ORCA_SLOT_UNPACKED'
/** The host received other bytes than the download had: the local copy is damaged. */
export const PACKED_SLOT_MISMATCH_EXIT = 66

export type PackedSlotSource = {
  slot: PackedOrcadSlot
  /** An installed Node slot on the host, whose runtime unpacks the file. */
  nodeSlotDir: string
}

const UNPACK_SCRIPT = [
  `const { spawn } = require('node:child_process'); const hash = require('node:crypto').createHash('sha256');`,
  `const [stage, path, sha] = process.argv.slice(1); const depth = path.split('/').length;`,
  `const tar = spawn('tar', ['-xf', '-', '-C', stage, '--strip-components=' + depth, path], { stdio: ['pipe', 'inherit', 'inherit'] });`,
  // tar may close its input before the padding at the end, so its exit code decides, not the pipe.
  `let open = true; const wait = new Promise((ok) => tar.stdin.on('error', ok).on('close', ok)).then(() => { open = false; });`,
  `const ended = new Promise((ok, no) => tar.on('error', no).on('close', (code) => code === 0 ? ok() : no(new Error('tar exited with ' + code))));`,
  `const fail = (error) => { console.error(error.message); process.exit(String(error.code).startsWith('ZSTD_') ? ${PACKED_SLOT_MISMATCH_EXIT} : 1); };`,
  `ended.catch(fail); (async () => { const unpacked = require('node:zlib').createZstdDecompress();`,
  `const read = require('node:stream/promises').pipeline(process.stdin, unpacked, async (chunks) => { for await (const chunk of chunks) { hash.update(chunk);`,
  `if (open && !tar.stdin.write(chunk)) await Promise.race([wait, new Promise((ok) => tar.stdin.once('drain', ok))]); } });`,
  `await read; tar.stdin.end(); await ended; if (hash.digest('hex') !== sha) process.exit(${PACKED_SLOT_MISMATCH_EXIT}); console.log('${UNPACKED}'); process.exit(0); })().catch(fail);`
].join(' ')

/** Waits as long as each chunk took to leave, so terminals sharing the connection keep about half of it. */
async function* halfSpeed(path: string): AsyncGenerator<Buffer> {
  let askedAt = 0
  for await (const chunk of createReadStream(path, { highWaterMark: CHUNK_BYTES })) {
    if (askedAt) {
      await delay(Math.min(1_000, performance.now() - askedAt))
    }
    askedAt = performance.now()
    yield chunk
  }
}

export async function uploadPackedOrcadSlot(options: {
  conn: OrcadHostTransport
  host: RemoteHostPlatform
  source: PackedSlotSource
  stageDir: string
  signal?: AbortSignal
}): Promise<void> {
  const { conn, host, source, stageDir, signal } = options
  const { path, slotPath, unpackedSha256 } = source.slot
  const args = [UNPACK_SCRIPT, stageDir, slotPath, unpackedSha256].map(quotePosixShell).join(' ')
  const output = await execCommand(
    conn,
    `${orcadNodeSlotRuntimeCommand(host, source.nodeSlotDir)}"$orcad_runtime" -e ${args}`,
    {
      signal,
      stdin: Readable.from(halfSpeed(path), { objectMode: false, highWaterMark: CHUNK_BYTES }),
      timeoutMs: UPLOAD_TIMEOUT_MS
    }
  )
  if (output.trim() !== UNPACKED) {
    throw new Error('The host did not confirm that it unpacked the server.')
  }
}
