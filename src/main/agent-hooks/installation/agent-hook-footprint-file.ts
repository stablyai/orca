import { lstatSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { readNodeFileSyncWithinLimit } from '../../../shared/file-content/node-bounded-file-reader'
import { openDirectorySync } from '../../../shared/open-directory'
import { MAX_AGENT_STATE_FILE_BYTES } from '../../codex/configuration/agent-state-file-reader'

export type AgentHookFootprint = 'present' | 'absent' | 'unknown'

export type AgentHookFootprintFileOptions = {
  allowEmpty?: boolean
}

const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

export function combineAgentHookFootprints(
  checks: Iterable<AgentHookFootprint>
): AgentHookFootprint {
  let result: AgentHookFootprint = 'absent'
  for (const check of checks) {
    if (check === 'present') {
      return 'present'
    }
    if (check === 'unknown') {
      result = 'unknown'
    }
  }
  return result
}

export function isDamagedAgentHookFootprintRead(
  buffer: Buffer,
  expectedSize: number,
  options: AgentHookFootprintFileOptions = {}
): boolean {
  return (
    buffer.length < expectedSize ||
    (!options.allowEmpty && buffer.length === 0) ||
    buffer.includes(0)
  )
}

export function readAgentHookFootprintFile(
  path: string,
  inspect: (text: string) => AgentHookFootprint,
  options: AgentHookFootprintFileOptions = {}
): AgentHookFootprint {
  if (!isAbsolute(path)) {
    return 'unknown'
  }
  try {
    lstatSync(path)
  } catch (error) {
    return isDefinitiveAbsence(error) ? 'absent' : 'unknown'
  }
  try {
    const { buffer, stats } = readNodeFileSyncWithinLimit(path, MAX_AGENT_STATE_FILE_BYTES, {
      regularFileOnly: true
    })
    if (isDamagedAgentHookFootprintRead(buffer, stats.size, options)) {
      return 'unknown'
    }
    return inspect(UTF8_DECODER.decode(buffer))
  } catch {
    // A path we just saw can be a broken link or have changed underneath the read.
    return 'unknown'
  }
}

export function readAgentHookFootprintDirectory(
  path: string,
  limit: number,
  inspect: (name: string, childPath: string) => AgentHookFootprint
): AgentHookFootprint {
  if (!isAbsolute(path)) {
    return 'unknown'
  }
  try {
    lstatSync(path)
  } catch (error) {
    return isDefinitiveAbsence(error) ? 'absent' : 'unknown'
  }
  try {
    const directory = openDirectorySync(path)
    try {
      function* entries(): Iterable<AgentHookFootprint> {
        for (let index = 0; index < limit; index++) {
          const item = directory.readSync()
          if (item === null) {
            return
          }
          yield inspect(item.name, join(path, item.name))
        }
        if (directory.readSync() !== null) {
          yield 'unknown'
        }
      }
      return combineAgentHookFootprints(entries())
    } finally {
      directory.closeSync()
    }
  } catch {
    return 'unknown'
  }
}
