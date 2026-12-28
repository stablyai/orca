import { randomUUID } from 'node:crypto'
import { chmodSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { sweepStaleAgentHookEndpointTemps } from './agent-hook-endpoint-temp-cleanup'

export const AGENT_HOOK_CURL_CONFIG_FILE_NAME = 'endpoint.curl'

export function getEndpointFileName(): string {
  // Use native sourceable extensions: POSIX .env / Windows .cmd; OpenCode accepts both.
  return process.platform === 'win32' ? 'endpoint.cmd' : 'endpoint.env'
}

export function isShellSafeEndpointValue(value: string): boolean {
  // Shell-sourced values must be safe and nonempty or KEY= would clear inherited state.
  return /^[A-Za-z0-9._:/-]+$/.test(value)
}

export type EndpointFileFields = {
  port: number
  token: string
  env: string
  version: string
  transport?: string
  openCodeTui?: boolean
}

/** Atomically publish; false lets callers fall back to PTY env. Keep aligned with AgentHookServer.writeEndpointFile. */
export function writeEndpointFile(
  endpointDir: string,
  finalPath: string,
  fields: EndpointFileFields
): boolean {
  const prefix = process.platform === 'win32' ? 'set ' : ''
  const coreValues: [string, string][] = [
    ['ORCA_AGENT_HOOK_PORT', String(fields.port)],
    ['ORCA_AGENT_HOOK_TOKEN', fields.token],
    ['ORCA_AGENT_HOOK_ENV', fields.env],
    ['ORCA_AGENT_HOOK_VERSION', fields.version]
  ]
  const valuesToWrite: [string, string][] = [...coreValues]
  if (fields.transport) {
    valuesToWrite.push(['ORCA_AGENT_HOOK_TRANSPORT', fields.transport])
  }
  if (fields.openCodeTui) {
    valuesToWrite.push(['ORCA_AGENT_HOOK_OPENCODE_TUI', '1'])
  }
  for (const [key, value] of valuesToWrite) {
    if (!isShellSafeEndpointValue(value)) {
      console.error(
        `[agent-hooks] refusing to write endpoint file: ${key} contains ` +
          'characters unsafe for shell sourcing. Falling back to PTY env.'
      )
      return false
    }
  }
  const lines = valuesToWrite.map(([key, value]) => `${prefix}${key}=${value}`)
  if (process.platform === 'win32') {
    // WSL hooks dot-source endpoint.cmd (cmd skips `:`); omit TRANSPORT so WSL hooks stay on form posts instead of /mnt/c cache I/O.
    lines.unshift(`:; ${coreValues.map(([key, value]) => `${key}=${value}`).join(' ')}; return 0 #`)
  }
  const curlConfigPath = join(endpointDir, AGENT_HOOK_CURL_CONFIG_FILE_NAME)
  try {
    // Keep the endpoint directory owner-only to hide this install from other local users.
    mkdirSync(endpointDir, { recursive: true, mode: 0o700 })
    if (process.platform !== 'win32') {
      // Creation mode does not repair existing directories; chmod them on POSIX.
      try {
        chmodSync(endpointDir, 0o700)
      } catch {
        // best-effort
      }
    }
    // Bound crash-orphan sweeps even in tampered directories.
    sweepStaleAgentHookEndpointTemps(endpointDir)
    const separator = process.platform === 'win32' ? '\r\n' : '\n'
    // Publish endpoint.curl first; best-effort so a concurrent Windows curl.exe read lock never blocks endpoint.cmd publication.
    let curlConfigPublished = false
    const filesToPublish: readonly {
      targetPath: string
      content: () => string
      optional: boolean
    }[] = [
      {
        targetPath: curlConfigPath,
        content: () => `header = "X-Orca-Agent-Hook-Token: ${fields.token}"${separator}`,
        optional: true
      },
      {
        targetPath: finalPath,
        content: () => {
          const out = [...lines]
          if (process.platform === 'win32' && curlConfigPublished) {
            // Expand relative to endpoint.cmd so paths with spaces or % signs stay literal in cmd.exe.
            out.push(`set "ORCA_AGENT_HOOK_CURL_CONFIG=%~dp0${AGENT_HOOK_CURL_CONFIG_FILE_NAME}"`)
          }
          out.push('')
          return out.join(separator)
        },
        optional: false
      }
    ]
    for (const file of filesToPublish) {
      const tmpPath = join(endpointDir, `.endpoint-${process.pid}-${randomUUID()}.tmp`)
      let tmpWritten = false
      try {
        writeFileSync(tmpPath, file.content(), { mode: 0o600 })
        tmpWritten = true
        renameSync(tmpPath, file.targetPath)
        if (file.optional) {
          curlConfigPublished = true
        }
      } catch (err) {
        if (tmpWritten) {
          try {
            unlinkSync(tmpPath)
          } catch {
            // tmp may already be gone
          }
        }
        if (!file.optional) {
          throw err
        }
      }
    }
    return true
  } catch (err) {
    console.error('[agent-hooks] failed to write endpoint file:', err)
    return false
  }
}
