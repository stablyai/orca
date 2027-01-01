// GJC's broker starts every chat's session host with its own environment, so a chat's tools find
// their chat through the file Orca writes under the session id GJC exports to them. The file holds
// the 32-byte session token (0600, in a 0700 folder); the CLI's callerPid is advisory, not
// transport-attested identity, layered on top of that local-cli-only token.

import { randomBytes, randomUUID } from 'node:crypto'
import { mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  SHARED_TOOL_PROCESS_BOT_FIELD,
  SHARED_TOOL_PROCESS_SESSION_ID_PATTERN
} from '#shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { isRecord } from '#shared/validation/record'
import { withFileTransactionLock } from '../filesystem/file-transaction-lock'
import type { SharedToolProcessConfig } from '../runtime/agent-session/environment/shared-tool-process-session-env'
import { gajaeCodeUserHome, resolveGajaeCodeHomeForEnv } from './gajae-code-configured-model'
import { renameWithWindowsRetry } from '../filesystem/windows-rename-retry'
import { readGajaeCodeHostPid } from './gajae-code-session-host'
import { bindDescendantCaller } from '../runtime/agent-session/ownership/agent-session-process-identity-probe'

const SESSION_ID = new RegExp(`^${SHARED_TOOL_PROCESS_SESSION_ID_PATTERN}$`)

const PUBLICATION = 'orcaPublication'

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
  bindCaller: async (providerSessionId, request) => {
    const hostPid = await readGajaeCodeHostPid(request, providerSessionId)
    if (!hostPid) {
      throw new Error('Gajae Code did not identify the process that runs this chat’s tools')
    }
    return bindDescendantCaller(hostPid)
  },
  publishSessionEnv: async ({ env, providerSessionId, values, live, mustReach }) => {
    if (!SESSION_ID.test(providerSessionId)) {
      throw new Error('GJC named its session with characters Orca does not write to a file name')
    }
    const home = resolveGajaeCodeHomeForEnv(env, gajaeCodeUserHome(env))
    const dir = join(home, 'orca-sessions')
    await mkdir(dir, { recursive: true, mode: 0o700 })
    const file = join(await realpath(dir), `${providerSessionId}.json`)
    const publication = randomUUID()
    const botMark = { [SHARED_TOOL_PROCESS_BOT_FIELD]: '1' }
    const published = await withFileTransactionLock(file, async () => {
      if (!live()) {
        return false
      }
      await writeStaged(file, {
        ...values,
        ...(mustReach ? botMark : {}),
        [PUBLICATION]: publication
      })
      return true
    })
    return async () => {
      if (!published) {
        return
      }
      await withFileTransactionLock(file, async () => {
        const current = await readFile(file, 'utf8').catch((error: unknown) => {
          if (isDefinitiveAbsence(error)) {
            return null
          }
          throw error
        })
        const observed: unknown = current === null ? null : JSON.parse(current)
        if (!isRecord(observed) || observed[PUBLICATION] !== publication) {
          return
        }
        // A bot's shell that outlives its chat must still be refused, not run as the owner.
        await (mustReach ? writeStaged(file, botMark) : rm(file, { force: true }))
      })
    }
  }
}
