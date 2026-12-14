import { createReadStream, createWriteStream } from 'node:fs'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'

const NEWLINE = 0x0a

/** The session_meta line without the provider it was made under; any other line as it is. */
function withoutModelProvider(line: string): string {
  try {
    const record: unknown = JSON.parse(line)
    if (!record || typeof record !== 'object' || !('type' in record) || !('payload' in record)) {
      return line
    }
    const { payload } = record
    if (record.type !== 'session_meta' || !payload || typeof payload !== 'object') {
      return line
    }
    if (!('model_provider' in payload)) {
      return line
    }
    const { model_provider: _dropped, ...rest } = payload
    return JSON.stringify({ ...record, payload: rest })
  } catch {
    return line
  }
}

/**
 * Codex resumes a thread only under the provider its first line names, and that provider (a
 * coordinator's credential gateway, say) is often not configured on the host it moves to. Without
 * one, Codex uses the provider and login of the home this host launches it in.
 */
export async function copyCodexRolloutForThisHost(source: string, target: string): Promise<void> {
  let head: Buffer | null = Buffer.alloc(0)
  const firstLine = (bytes: Buffer): Buffer =>
    Buffer.from(withoutModelProvider(bytes.toString('utf8')), 'utf8')
  await pipeline(
    createReadStream(source),
    new Transform({
      transform(chunk: Buffer, _encoding, done) {
        if (!head) {
          done(null, chunk)
          return
        }
        head = Buffer.concat([head, chunk])
        const end = head.indexOf(NEWLINE)
        if (end === -1) {
          done()
          return
        }
        const out = Buffer.concat([firstLine(head.subarray(0, end)), head.subarray(end)])
        head = null
        done(null, out)
      },
      flush(done) {
        done(null, head && head.length > 0 ? firstLine(head) : undefined)
      }
    }),
    createWriteStream(target, { mode: 0o600 })
  )
}
