// GJC's broker starts every chat's session host with its own environment, so a chat's tools find
// their chat through the file Orca writes under the session id GJC exports to them.

import { randomBytes } from 'node:crypto'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  SHARED_TOOL_PROCESS_BOT_FIELD,
  SHARED_TOOL_PROCESS_SESSION_ID_PATTERN
} from '#shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { inSessionFileTurn } from '../hermes/hermes-session-file-queue'
import type { SharedToolProcessConfig } from '../runtime/agent-session/environment/shared-tool-process-session-env'
import { gajaeCodeUserHome, resolveGajaeCodeHomeForEnv } from './gajae-code-configured-model'
import { renameWithWindowsRetry } from '../filesystem/windows-rename-retry'

const SESSION_ID = new RegExp(`^${SHARED_TOOL_PROCESS_SESSION_ID_PATTERN}$`)

/** Each file's latest publication; files are written and removed only in this process. */
const owners = new Map<string, symbol>()

/** Renamed into place so a tool spawned meanwhile never reads half a file. */
async function writeStaged(
  file: string,
  values: Readonly<Record<string, string | null>>
): Promise<void> {
  const staged = `${file}.${randomBytes(6).toString('hex')}.tmp`
  try {
    await writeFile(staged, JSON.stringify(values), { mode: 0o600 })
    await renameWithWindowsRetry(staged, file)
  } catch (error) {
    // Removing a partial file must not hide the write or rename error.
    await rm(staged, { force: true }).catch(() => undefined)
    throw error
  }
}

export const GAJAE_CODE_SHARED_TOOLS: SharedToolProcessConfig = {
  sessionEnvGap: async () => null,
  publishSessionEnv: async ({ env, providerSessionId, values, live, mustReach }) => {
    if (!SESSION_ID.test(providerSessionId)) {
      throw new Error('GJC named its session with characters Orca does not write to a file name')
    }
    const home = resolveGajaeCodeHomeForEnv(env, gajaeCodeUserHome(env))
    const dir = join(home, 'orca-sessions')
    const file = join(dir, `${providerSessionId}.json`)
    const publication = Symbol(providerSessionId)
    const botMark = { [SHARED_TOOL_PROCESS_BOT_FIELD]: '1' }
    await inSessionFileTurn(file, async () => {
      // A child that exited while this waited must not replace a reopened chat's file.
      if (!live()) {
        return
      }
      await mkdir(dir, { recursive: true, mode: 0o700 })
      await writeStaged(file, mustReach ? { ...values, ...botMark } : values)
      owners.set(file, publication)
    })
    return () =>
      inSessionFileTurn(file, async () => {
        // A later child of the same conversation owns the file now.
        if (owners.get(file) !== publication) {
          return
        }
        owners.delete(file)
        // A bot's shell that outlives its chat must still be refused, not run as the owner.
        await (mustReach ? writeStaged(file, botMark) : rm(file, { force: true }))
      })
  }
}
