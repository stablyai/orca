import { constants } from 'node:fs'
import { lstat, open, readlink, realpath, stat } from 'node:fs/promises'
import { isAbsolute, join, parse, relative, sep } from 'node:path'
import { throwIfSignalAborted } from '../../../../shared/concurrency/abort-signal-reason'
import * as fail from '../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import type { GoneRunUsageLimitProof } from '../../../native-chat/agent-session-wire/delivery/structured-agent-session-pending-gone-run-commit'
import { errnoCodeOrUnknown } from '../../../../shared/errors/errno-code'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'

const MAX_TAIL_BYTES = 256 * 1024
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const THREAD_ID = new RegExp(`^${UUID}$`, 'i')
const DATED_ROLLOUT = new RegExp(
  `(?:^|/)sessions/(\\d{4}/\\d{2}/\\d{2}/rollout-[^/:]+-(${UUID})(?:_${UUID})?\\.jsonl)$`,
  'i'
)

export function canonicalCodexGoneRunThreadId(value: unknown): string | undefined {
  return typeof value === 'string' && THREAD_ID.test(value) ? value.toLowerCase() : undefined
}

function stripExtendedDrivePath(path: string): string {
  return path.replace(/^[\\/]{2}\?[\\/](?=[a-z]:[\\/])/i, '')
}

export function extractCodexDatedPlainRolloutSuffix(
  rawPath: unknown,
  expectedThreadId: string
): string | undefined {
  if (typeof rawPath !== 'string' || rawPath.length > 4096) {
    return
  }
  const path = stripExtendedDrivePath(rawPath).replace(/\\/g, '/')
  const withoutDrive = path.replace(/^[a-z]:(?=\/)/i, '')
  if (
    path.startsWith('//') ||
    /[:\0]/.test(withoutDrive) ||
    withoutDrive.split('/').includes('..')
  ) {
    return
  }
  const match = DATED_ROLLOUT.exec(withoutDrive)
  return match?.[2].toLowerCase() === expectedThreadId.toLowerCase() &&
    Buffer.byteLength(match[1].slice(match[1].lastIndexOf('/') + 1)) <= 255
    ? match[1]
    : undefined
}

export function localCodexGoneRunPath(path: unknown): string | undefined {
  if (typeof path !== 'string') {
    return
  }
  const local = stripExtendedDrivePath(path)
  if (local.includes('\0') || /^[\\/]{2}/.test(local)) {
    return
  }
  if (process.platform === 'win32') {
    return /^[a-z]:[\\/][^:]*$/i.test(local) ? local : undefined
  }
  return local.startsWith('/') && !local.includes(':') ? local : undefined
}

class UnsupportedCodexGoneRunPath extends Error {}

export function isUnsupportedCodexGoneRunPath(error: unknown): boolean {
  return (
    error instanceof UnsupportedCodexGoneRunPath ||
    /^(ENAMETOOLONG|EINVAL)$/.test(errnoCodeOrUnknown(error))
  )
}

export function resolveLocalCodexGoneRunPath(base: string, path: string): string {
  const absolute = localCodexGoneRunPath(path)
  if (absolute) {
    return absolute
  }
  if (!path || /^[\\/]|[:\0]/.test(path) || (process.platform !== 'win32' && path.includes('\\'))) {
    throw new UnsupportedCodexGoneRunPath()
  }
  return `${base}${base.endsWith(sep) ? '' : sep}${path}`
}

/** Check each link before following it. A realpath alone can cross a UNC junction. */
export async function physicalLocalCodexGoneRunPath(
  path: string,
  signal?: AbortSignal,
  sessionsRoot?: string,
  depth = 0
): Promise<string> {
  const local = localCodexGoneRunPath(path)
  if (!local || depth >= 40) {
    throw new UnsupportedCodexGoneRunPath()
  }
  const { root } = parse(local)
  let current = root
  for (const segment of local
    .slice(root.length)
    .split(process.platform === 'win32' ? /[\\/]+/ : /\/+/)
    .filter(Boolean)) {
    throwIfSignalAborted(signal)
    const next = join(current, segment)
    const entry = await lstat(next).catch((error: unknown) => {
      const suffix = sessionsRoot ? relative(sessionsRoot, next) : ''
      if (
        isDefinitiveAbsence(error) &&
        (isAbsolute(suffix) || suffix === '..' || suffix.startsWith(`..${sep}`))
      ) {
        throw new UnsupportedCodexGoneRunPath()
      }
      throw error
    })
    if (entry.isSymbolicLink()) {
      throwIfSignalAborted(signal)
      const target = resolveLocalCodexGoneRunPath(current, await readlink(next))
      current = await physicalLocalCodexGoneRunPath(target, signal, sessionsRoot, depth + 1)
    } else {
      current = next
    }
  }
  throwIfSignalAborted(signal)
  const physical = localCodexGoneRunPath(await realpath(current))
  if (!physical) {
    throw new UnsupportedCodexGoneRunPath()
  }
  return physical
}

export async function readCodexGoneRunRolloutTail(
  home: string,
  suffix: string,
  signal: AbortSignal
): Promise<string | null> {
  try {
    const root = await physicalLocalCodexGoneRunPath(join(home, 'sessions'), signal)
    const file = await physicalLocalCodexGoneRunPath(join(root, ...suffix.split('/')), signal, root)
    const actual = relative(root, file).split(sep).join('/')
    const windows = process.platform === 'win32'
    if (windows ? actual.toLowerCase() !== suffix.toLowerCase() : actual !== suffix) {
      throw new UnsupportedCodexGoneRunPath()
    }
    throwIfSignalAborted(signal)
    if (!(await stat(file)).isFile()) {
      throw new UnsupportedCodexGoneRunPath()
    }
    throwIfSignalAborted(signal)
    const handle = await open(
      file,
      constants.O_RDONLY | (windows ? 0 : constants.O_NONBLOCK | constants.O_NOFOLLOW)
    )
    try {
      throwIfSignalAborted(signal)
      const info = await handle.stat()
      if (!info.isFile()) {
        throw new UnsupportedCodexGoneRunPath()
      }
      const length = Math.min(info.size, MAX_TAIL_BYTES)
      const offset = info.size - length
      const buffer = Buffer.allocUnsafe(length)
      throwIfSignalAborted(signal)
      const { bytesRead } = await handle.read(buffer, 0, length, offset)
      if (bytesRead !== length) {
        throw new Error('Codex rollout changed during recovery')
      }
      const raw = buffer.toString('utf8')
      if (offset === 0) {
        return raw
      }
      const firstNewline = raw.indexOf('\n')
      return firstNewline === -1 ? '' : raw.slice(firstNewline + 1)
    } finally {
      await handle.close()
    }
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  }
}

export function codexLimitProof(
  itemId: string,
  began: number,
  m: { at: number; resetsAt?: number; message?: string }
): Extract<GoneRunUsageLimitProof, { kind: 'usage-limit' }> {
  const usageLimit = m.resetsAt === undefined ? undefined : { resetsAt: m.resetsAt }
  const detail = m.message ? fail.providerDiagnostic(m.message, 'person') : undefined
  const f = fail.agentSessionFailureFact('usageLimitReached', { usageLimit, detail })
  const words = agentSessionFailureWords(f, { agentName: 'Codex', surface: 'row' })
  return {
    kind: 'usage-limit',
    completedAt: Math.max(m.at, began),
    statusItemId: `codex-rollout-usage-limit:${itemId}`,
    statusBody: { kind: 'status', tone: 'warning', ...words },
    settlementId: `codex-rollout-turn-end:${itemId}`
  }
}
