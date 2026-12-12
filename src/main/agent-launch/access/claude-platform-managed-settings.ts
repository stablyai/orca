import { userInfo } from 'node:os'
import { posix } from 'node:path'
import { runProcess } from '@orca/process-host'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { readNodeFileWithinLimit } from '../../../shared/file-content/node-bounded-file-reader'
import { MAX_AGENT_STATE_FILE_BYTES } from '../../codex/configuration/agent-state-file-reader'
import { MACOS_MANAGED_PREFERENCES_DIR } from '../../orca-profiles/managed-policy/managed-policy-paths'
import {
  loadWindowsNativeRegistry,
  WINDOWS_REG_EXPAND_SZ,
  WINDOWS_REG_SZ
} from '../../windows/windows-native-registry'

function windowsSettings(): unknown[] | null {
  const registry = loadWindowsNativeRegistry()
  const settings: unknown[] = []
  for (const hive of [registry.HK.LM, registry.HK.CU]) {
    const values = registry.getRegistryKey(hive, 'SOFTWARE\\Policies\\ClaudeCode')
    // The native registry contract distinguishes a missing key from a failed read.
    if (values === null) {
      continue
    }
    if (!values) {
      return null
    }
    for (const [name, entry] of Object.entries(values)) {
      if (name.toLowerCase() !== 'settings') {
        continue
      }
      if (
        !entry ||
        (entry.type !== WINDOWS_REG_SZ && entry.type !== WINDOWS_REG_EXPAND_SZ) ||
        typeof entry.value !== 'string' ||
        Buffer.byteLength(entry.value) > MAX_AGENT_STATE_FILE_BYTES ||
        (entry.type === WINDOWS_REG_EXPAND_SZ && /%[^%]+%/.test(entry.value))
      ) {
        return null
      }
      settings.push(JSON.parse(entry.value))
    }
  }
  return settings
}

async function macSettings(): Promise<unknown[] | null> {
  const user = userInfo().username
  if (!user || user === '.' || user === '..' || user.includes('/')) {
    return null
  }
  const settings: unknown[] = []
  for (const scope of ['', user]) {
    const file = posix.join(MACOS_MANAGED_PREFERENCES_DIR, scope, 'com.anthropic.claudecode.plist')
    let input: Buffer
    try {
      const data = await readNodeFileWithinLimit(file, MAX_AGENT_STATE_FILE_BYTES, {
        regularFileOnly: true
      })
      input = data.buffer
    } catch (error) {
      if (isDefinitiveAbsence(error)) {
        continue
      }
      return null
    }
    // Convert the bounded bytes already inspected. No launch environment or policy in argv.
    const result = await runProcess({
      program: '/usr/bin/plutil',
      args: ['-convert', 'json', '-o', '-', '-'],
      env: {},
      input,
      maxOutputBytes: MAX_AGENT_STATE_FILE_BYTES,
      timeoutMs: 4_000
    })
    if (result.code !== 0 || result.timedOut || result.outputTruncated) {
      return null
    }
    settings.push(JSON.parse(result.stdout))
  }
  return settings
}

/** A local policy can supersede or contribute to JSON even with --setting-sources disabled.
 * Check each candidate conservatively instead of inferring the CLI's policy precedence mode. */
export async function claudePlatformManagedSettings(): Promise<unknown[] | null> {
  try {
    if (process.platform === 'win32') {
      return windowsSettings()
    }
    if (process.platform === 'darwin') {
      return await macSettings()
    }
    return []
  } catch {
    return null
  }
}
