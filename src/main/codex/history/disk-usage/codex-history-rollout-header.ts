import { closeSync, openSync, readSync } from 'node:fs'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { extractString } from '../../../../shared/text/trimmed-string'
import { parseJsonObject } from '../../../ai-vault/parsing/session-json-object'
import { asRecord } from '../../../ai-vault/parsing/session-record-fields'
import { readCodexNonUserOrigin } from '../../../ai-vault/scanners/codex/session-scanner-codex-non-user-origin'
import { readAdmittedZstdRollout } from '../cleanup/codex-rollout-zstd-admission'

export const ROLLOUT_HEADER_BYTES = 4096

function parseHeaderCwd(text: string, eof: boolean): string | null {
  const lines = text.split(/\r?\n/)
  let sawMeta = false
  let cwd: string | null = null
  for (let i = 0, n = eof ? lines.length : lines.length - 1; i < n; i += 1) {
    const record = parseJsonObject(lines[i].trim())
    const payload = asRecord(record?.payload)
    if (!record || !payload) {
      continue
    }
    const found = extractString(payload.cwd)
    if (record.type === 'session_meta' && !sawMeta) {
      if (readCodexNonUserOrigin(payload)) {
        return null
      }
      sawMeta = true
      if (found) {
        return parseWslUncPath(found) ? null : found
      }
    } else if (record.type === 'turn_context' && found && !parseWslUncPath(found)) {
      cwd = found
    }
  }
  return cwd
}

export type ZstdRolloutProbe = { ok: boolean; cwd: string | null }

export async function probeZstdRollout(path: string, wantCwd: boolean): Promise<ZstdRolloutProbe> {
  const header = await readAdmittedZstdRollout(path, wantCwd ? ROLLOUT_HEADER_BYTES : 0).catch(
    () => null
  )
  if (header === null) {
    return { ok: false, cwd: null }
  }
  const cwd = wantCwd
    ? parseHeaderCwd(header.toString('utf8'), header.length < ROLLOUT_HEADER_BYTES)
    : null
  return { ok: true, cwd }
}

export function readPlainRolloutHeaderCwd(path: string, buf: Buffer): string | null {
  try {
    const fd = openSync(path, 'r')
    try {
      const n = readSync(fd, buf, 0, ROLLOUT_HEADER_BYTES, 0)
      return parseHeaderCwd(buf.toString('utf8', 0, n), n < ROLLOUT_HEADER_BYTES)
    } finally {
      closeSync(fd)
    }
  } catch {
    return null
  }
}
