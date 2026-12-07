import { createHash } from 'node:crypto'
import { open, realpath, stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { resolveExecutableCommandAsync } from '../../shared/shell/command-resolution/node-cli-command-async-resolution'
import { pathEnvRelativeTo } from '../../shared/shell/command-resolution/node-cli-command-resolution'

export type AntigravityProcessPerSessionTargetInput = {
  command: string
  prefixArgs?: readonly string[]
  env?: Readonly<Record<string, string>>
  cwd?: string
  signal?: AbortSignal
}

export type ResolvedProcessPerSessionTarget =
  | { status: 'missing' }
  | {
      status: 'ready'
      executable: string
      cacheKey: string
      identity: string
      persistable: boolean
    }

async function isNativeExecutable(filePath: string): Promise<boolean> {
  let handle
  try {
    handle = await open(filePath, 'r')
    const header = Buffer.alloc(4)
    const { bytesRead } = await handle.read(header, 0, 4, 0)
    if (bytesRead < 2) {
      return false
    }
    if (header[0] === 0x4d && header[1] === 0x5a) {
      return true
    }
    if (bytesRead < 4) {
      return false
    }
    if (header[0] === 0x7f && header[1] === 0x45 && header[2] === 0x4c && header[3] === 0x46) {
      return true
    }
    const magic = header.readUInt32BE(0)
    return (
      magic === 0xfeedface ||
      magic === 0xfeedfacf ||
      magic === 0xcefaedfe ||
      magic === 0xcffaedfe ||
      magic === 0xcafebabe ||
      magic === 0xbebafeca
    )
  } catch {
    return false
  } finally {
    await handle?.close().catch(() => undefined)
  }
}

/** Resolves an absolute or PATH command into its executable path, cache key, and persistence eligibility. */
export async function resolveProcessPerSessionTarget(
  input: AntigravityProcessPerSessionTargetInput
): Promise<ResolvedProcessPerSessionTarget> {
  const prefixArgs = input.prefixArgs ?? []
  const env = input.env ?? {}
  let executable: string | null
  if (isAbsolute(input.command)) {
    executable = input.command
  } else {
    const rawPath = env.PATH ?? env.Path
    const pathEnv = rawPath ? pathEnvRelativeTo(rawPath, input.cwd ?? process.cwd()) : ''
    executable = pathEnv
      ? await resolveExecutableCommandAsync(input.command, {
          pathEnv,
          signal: input.signal
        })
      : null
  }
  if (!executable) {
    return { status: 'missing' }
  }
  let realExecutable: string
  let execStats
  try {
    realExecutable = await realpath(executable)
    execStats = await stat(realExecutable)
    if (!execStats.isFile()) {
      return { status: 'missing' }
    }
  } catch {
    return { status: 'missing' }
  }
  if (prefixArgs.length === 0 && (await isNativeExecutable(realExecutable))) {
    return {
      status: 'ready',
      executable,
      cacheKey: realExecutable,
      identity: `${execStats.size}:${execStats.mtimeMs}`,
      persistable: true
    }
  }
  // Shims and script launchers can route by env, cwd, or external state; deduplicate concurrent
  // probes without persisting answers across unrelated calls.
  const identityParts = [`${execStats.size}:${execStats.mtimeMs}`]
  for (const arg of prefixArgs) {
    if (!isAbsolute(arg)) {
      continue
    }
    try {
      const info = await stat(arg)
      identityParts.push(info.isFile() ? `${info.size}:${info.mtimeMs}` : 'non-file')
    } catch {
      identityParts.push('missing')
    }
  }
  const sortedEnv = Object.entries(env).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  const shimKey = createHash('sha256')
    .update(JSON.stringify([realExecutable, prefixArgs, input.cwd ?? null, sortedEnv]))
    .digest('hex')
  return {
    status: 'ready',
    executable,
    cacheKey: `shim:${shimKey}`,
    identity: identityParts.join('\0'),
    persistable: false
  }
}
