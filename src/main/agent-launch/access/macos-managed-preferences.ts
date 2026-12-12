import { userInfo } from 'node:os'
import { posix } from 'node:path'
import { runProcess } from '@orca/process-host'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { readNodeFileWithinLimit } from '../../../shared/file-content/node-bounded-file-reader'
import { MAX_AGENT_STATE_FILE_BYTES } from '../../codex/configuration/agent-state-file-reader'
import { MACOS_MANAGED_PREFERENCES_DIR } from '../../orca-profiles/managed-policy/managed-policy-paths'

/** Only managed preference locations: ordinary user defaults cannot establish administrator policy. */
export async function macosManagedPreferences(domain: string): Promise<unknown[] | null> {
  try {
    const user = userInfo().username
    if (
      !user ||
      user === '.' ||
      user === '..' ||
      /[/\\]/.test(user) ||
      !/^[a-z0-9.-]+$/i.test(domain)
    ) {
      return null
    }
    const settings: unknown[] = []
    for (const scope of ['', user]) {
      const file = posix.join(MACOS_MANAGED_PREFERENCES_DIR, scope, `${domain}.plist`)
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
  } catch {
    return null
  }
}
