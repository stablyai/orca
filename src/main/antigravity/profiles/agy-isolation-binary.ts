import { parseWindowsCmdShim } from '@orca/process-host/windows-cmd-shim-resolution'
import type { ProcessResult } from '@orca/process-host/process-spec'
import { createHash } from 'node:crypto'
import { constants as fsConstants, type Stats } from 'node:fs'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { isValidAppVersion } from '../../../shared/app-lifecycle/identity/app-version'
import { readEnvironmentVariable } from '../../../shared/shell/launch/environment-overlay'

export const MAX_PROBE_OUTPUT_BYTES = 16 * 1024
const [FULL_HASH_MAX, EDGE_HASH] = [128 * 1024, 64 * 1024]
const VER_SUFFIX =
  '(?:-[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)?(?:\\+[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)?'
const STRICT_VER_RE = new RegExp(
  `^(?:agy\\s+|v)?((?:0|[1-9]\\d*)\\.(?:0|[1-9]\\d*)\\.(?:0|[1-9]\\d*)${VER_SUFFIX})$`,
  'i'
)
const VER_CONFLICT_RE = new RegExp(
  `(?:^|[^0-9A-Za-z.])(?:agy\\s+|v)?(\\d+\\.\\d+\\.\\d+${VER_SUFFIX})(?![0-9A-Za-z]|\\.\\d)`,
  'gi'
)
const ACP_FLAGS = [/(?:^|\s)--gemini-dir(?:\s|$|=)/, /(?:^|\s)--app-data-dir(?:\s|$|=)/] as const
const POSIX_EXEC_RE = /^\s*exec\s+(?:"([^"\r\n]+)"|'([^'\r\n]+)'|([^\s"'\r\n]+))/m

type EnvMap = Readonly<Record<string, string | undefined>>
export type AgyProbeOutput = Pick<
  ProcessResult,
  'stdout' | 'stderr' | 'outputTruncated' | 'stdoutTruncated' | 'stderrTruncated'
>
export type ResolvedAgyBinary = { binaryPath: string; identity: string; cacheable: boolean }

const sha256 = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex')
const isAbs = (v: string, p: NodeJS.Platform) =>
  p === 'win32' ? path.win32.isAbsolute(v) : path.posix.isAbsolute(v)
const resolveRel = (base: string, rel: string, p: NodeJS.Platform) =>
  p === 'win32' && process.platform === 'win32'
    ? path.win32.resolve(path.win32.dirname(base), rel)
    : path.resolve(path.dirname(base), rel.replace(/\\/g, '/'))
const isTruncated = (r: AgyProbeOutput): boolean =>
  Boolean(
    r.outputTruncated ||
    r.stdoutTruncated ||
    r.stderrTruncated ||
    Buffer.byteLength(r.stdout, 'utf8') >= MAX_PROBE_OUTPUT_BYTES ||
    Buffer.byteLength(r.stderr, 'utf8') >= MAX_PROBE_OUTPUT_BYTES
  )

/** Strict single-version parser; rejects truncated, multi-line, leading-zero, or malformed strings. */
export function parseAgyVersionOutput(output: string): string | null {
  if (Buffer.byteLength(output, 'utf8') >= MAX_PROBE_OUTPUT_BYTES) {
    return null
  }
  const lines = output
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
  const ver = lines.length === 1 ? (STRICT_VER_RE.exec(lines[0]!)?.[1] ?? null) : null
  return ver && isValidAppVersion(ver) ? ver : null
}

/** Parses version from stdout or stderr-only output; fails closed on truncation or conflicts. */
export function parseAgyVersionRun(run: AgyProbeOutput): string | null {
  if (isTruncated(run)) {
    return null
  }
  if (!run.stdout.trim()) {
    return run.stderr.trim() ? parseAgyVersionOutput(run.stderr) : null
  }
  const ver = parseAgyVersionOutput(run.stdout)
  return ver && ![...run.stderr.matchAll(VER_CONFLICT_RE)].some((m) => m[1] !== ver) ? ver : null
}

export const hasAcpIsolationFlags = (run: AgyProbeOutput): boolean =>
  !isTruncated(run) && ACP_FLAGS.every((re) => re.test(`${run.stdout}\n${run.stderr}`))

function windowsExts(cmd: string, env: EnvMap): string[] {
  const raw = (readEnvironmentVariable(env, 'PATHEXT', 'win32') ?? '.EXE;.CMD;.BAT;.COM')
    .split(';')
    .map((e) => e.trim())
    .filter((e) => e.startsWith('.'))
  const list = path.win32.basename(cmd).includes('.') ? ['', ...raw] : raw
  return [
    ...new Set(
      process.platform === 'win32' ? list : list.flatMap((e) => (e ? [e, e.toLowerCase()] : ['']))
    )
  ]
}

async function resolveExec(
  command: string,
  env: EnvMap,
  platform: NodeJS.Platform,
  skipReal?: string
): Promise<{ binaryPath: string; info: Stats } | null> {
  const [cmd, isWin] = [command.trim(), platform === 'win32']
  const exts = isWin ? windowsExts(cmd, env) : ['']
  const hasSep = cmd.includes('/') || (isWin && cmd.includes('\\'))
  const candidates = !cmd
    ? []
    : hasSep
      ? isAbs(cmd, platform)
        ? exts.map((e) => `${cmd}${e}`)
        : []
      : (readEnvironmentVariable(env, 'PATH', platform) ?? '')
          .split(isWin ? ';' : ':')
          .map((d) => (isWin ? d.trim().replace(/^"(.*)"$/, '$1') : d))
          .filter((d) => Boolean(d) && isAbs(d, platform))
          .flatMap((d) => exts.map((e) => (isWin ? path.join : path.posix.join)(d, `${cmd}${e}`)))

  for (const c of candidates) {
    const binaryPath = await fs.realpath(c).catch(() => null)
    const info =
      binaryPath && binaryPath !== skipReal ? await fs.stat(binaryPath).catch(() => null) : null
    if (
      binaryPath &&
      info?.isFile() &&
      (isWin ||
        (await fs.access(c, fsConstants.X_OK).then(
          () => true,
          () => false
        )))
    ) {
      return { binaryPath, info }
    }
  }
  return null
}

async function fingerprintFile(filePath: string, preStat?: Stats) {
  const realPath = await fs.realpath(filePath).catch(() => null)
  const info = realPath ? (preStat ?? (await fs.stat(realPath).catch(() => null))) : null
  if (!realPath || !info?.isFile()) {
    return null
  }
  let handle: fs.FileHandle | undefined
  try {
    let [hash, sample, isShebang]: [string, Buffer | null, boolean] = ['', null, false]
    if (info.size <= FULL_HASH_MAX) {
      const buf = await fs.readFile(realPath)
      ;[hash, sample, isShebang] = [
        sha256(buf),
        buf.length <= EDGE_HASH ? buf : null,
        buf[0] === 0x23 && buf[1] === 0x21
      ]
    } else {
      handle = await fs.open(realPath, fsConstants.O_RDONLY)
      const [head, tail] = [Buffer.alloc(EDGE_HASH), Buffer.alloc(EDGE_HASH)]
      const [h, t] = [
        await handle.read(head, 0, EDGE_HASH, 0),
        await handle.read(tail, 0, EDGE_HASH, info.size - EDGE_HASH)
      ]
      isShebang = h.bytesRead >= 2 && head[0] === 0x23 && head[1] === 0x21
      hash = createHash('sha256')
        .update(head.subarray(0, h.bytesRead))
        .update(tail.subarray(0, t.bytesRead))
        .digest('hex')
    }
    return {
      realPath,
      sample,
      isShebang,
      stamp: `${realPath}\0${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}:${info.ctimeMs}:${info.mode}:${hash}`
    }
  } catch {
    return null
  } finally {
    await handle?.close().catch(() => undefined)
  }
}

/** Resolves `command` on trusted absolute paths and builds a content + shim-aware cache identity. */
export async function resolveAndFingerprintAgyBinary(
  command: string,
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform
): Promise<ResolvedAgyBinary | null> {
  const found = await resolveExec(command, env, platform)
  const primary = found ? await fingerprintFile(found.binaryPath, found.info) : null
  if (!primary) {
    return null
  }
  const pExt = platform === 'win32' ? (readEnvironmentVariable(env, 'PATHEXT', 'win32') ?? '') : ''
  const pathHash = sha256(`${readEnvironmentVariable(env, 'PATH', platform) ?? ''}\0${pExt}`)
  const parts = [primary.stamp]
  const isCmd = /\.(?:cmd|bat)$/i.test(primary.realPath)
  let cacheable = true
  if (isCmd || primary.isShebang) {
    parts.push(`path:${pathHash}`)
    const text = primary.sample?.toString('utf8')
    let fp: Awaited<ReturnType<typeof fingerprintFile>> = null
    if (text && isCmd) {
      const p = parseWindowsCmdShim(text)
      const rel = p ? (p.kind === 'direct' ? p.target : p.script) : null
      fp = rel ? await fingerprintFile(resolveRel(primary.realPath, rel, platform)) : null
    } else if (text) {
      const m = POSIX_EXEC_RE.exec(text)
      const target = m?.[1] ?? m?.[2] ?? m?.[3]
      fp =
        target && !/[$`]/.test(target)
          ? target.includes('/') || target.startsWith('.')
            ? await fingerprintFile(resolveRel(primary.realPath, target, platform))
            : await resolveExec(target, env, platform, primary.realPath).then((r) =>
                r ? fingerprintFile(r.binaryPath, r.info) : null
              )
          : null
    }
    if (fp) {
      parts.push(`target:${fp.stamp}`)
    } else {
      cacheable = false
    }
  }
  return { binaryPath: primary.realPath, identity: parts.join('\n'), cacheable }
}
