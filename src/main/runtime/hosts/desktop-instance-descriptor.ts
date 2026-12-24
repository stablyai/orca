import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { RuntimeDesktopInstanceIdentity } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { writeDurableSecureJsonFile } from '../../../shared/secure-storage/secure-file'

export const DESKTOP_INSTANCE_DESCRIPTOR_FILENAME = 'desktop-instance.json'
const MAX_DESCRIPTOR_BYTES = 4 * 1024

export type DesktopInstanceDescriptor = RuntimeDesktopInstanceIdentity & {
  v: 1
}

/**
 * Parse field 22 (`starttime`, clock ticks since boot) from Linux `/proc/<pid>/stat`.
 * Locates the last `)` of `(comm)` so process names with spaces or parentheses parse safely.
 */
export function parseLinuxProcStatStartTicks(statContent: string): string | null {
  const closeParen = statContent.lastIndexOf(')')
  if (closeParen === -1) {
    return null
  }
  const rest = statContent.slice(closeParen + 1).trim()
  if (!rest) {
    return null
  }
  const fields = rest.split(/\s+/)
  // Field 3 (`state`) is index 0 after `(comm)`, so field 22 (`starttime`) is index 19.
  const startTicks = fields[19]
  if (!startTicks || !/^\d+$/.test(startTicks)) {
    return null
  }
  return startTicks
}

export function readCurrentProcessStartTimeTicks(): string | null {
  if (process.platform !== 'linux') {
    return null
  }
  try {
    return parseLinuxProcStatStartTicks(readFileSync('/proc/self/stat', 'utf8'))
  } catch {
    return null
  }
}

export function buildDesktopInstanceIdentity(params: {
  runtimeId: string
  startedAt: number
  previousRuntimeId?: string | null
  pid?: number
  uid?: number | null
  processStartTimeTicks?: string | null
}): RuntimeDesktopInstanceIdentity {
  const previousRuntimeId = params.previousRuntimeId ?? null
  return {
    runtimeId: params.runtimeId,
    previousRuntimeId,
    restarted: previousRuntimeId !== null,
    pid: params.pid ?? process.pid,
    uid:
      params.uid !== undefined
        ? params.uid
        : typeof process.getuid === 'function'
          ? process.getuid()
          : null,
    processStartTimeTicks:
      params.processStartTimeTicks !== undefined
        ? params.processStartTimeTicks
        : readCurrentProcessStartTimeTicks(),
    startedAt: params.startedAt,
    platform: process.platform
  }
}

export function readDesktopInstanceDescriptor(dir: string): DesktopInstanceDescriptor | null {
  const filePath = join(dir, DESKTOP_INSTANCE_DESCRIPTOR_FILENAME)
  if (!existsSync(filePath)) {
    return null
  }
  try {
    if (statSync(filePath).size > MAX_DESCRIPTOR_BYTES) {
      return null
    }
    const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as Partial<DesktopInstanceDescriptor>
    if (
      parsed.v !== 1 ||
      typeof parsed.runtimeId !== 'string' ||
      parsed.runtimeId.length === 0 ||
      typeof parsed.pid !== 'number' ||
      typeof parsed.startedAt !== 'number'
    ) {
      return null
    }
    return parsed as DesktopInstanceDescriptor
  } catch {
    return null
  }
}

export function publishDesktopInstanceDescriptor(
  dir: string,
  params: {
    runtimeId: string
    startedAt: number
    pid?: number
    uid?: number | null
    processStartTimeTicks?: string | null
  }
): DesktopInstanceDescriptor {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const previous = readDesktopInstanceDescriptor(dir)
  const previousRuntimeId =
    previous && previous.runtimeId !== params.runtimeId
      ? previous.runtimeId
      : (previous?.previousRuntimeId ?? null)
  const descriptor: DesktopInstanceDescriptor = {
    v: 1,
    ...buildDesktopInstanceIdentity({
      ...params,
      previousRuntimeId
    })
  }
  writeDurableSecureJsonFile(join(dir, DESKTOP_INSTANCE_DESCRIPTOR_FILENAME), descriptor)
  return descriptor
}
