import { existsSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { savedAgyMinimum } from '#shared/agent-accounts/antigravity/antigravity-cli-login'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { hasReachedAppVersion } from '#shared/app-lifecycle/identity/app-version'

const readyFile = () =>
  join(getAppEnvironment().getPath('userData'), 'antigravity-private-logins.json')

// One answer per run: launches, restores and listeners built from different ones overwrite logins.
let ready = false
let noted = false

/** An earlier run saw an agy that can keep each saved account's login apart. Never taken back. */
export const agyWasReady = (): boolean => ready

/** Once at start, before anything asks. */
export function readAgyReadiness(): boolean {
  return (ready = existsSync(readyFile()))
}

export async function noteReadyAgy(version: string | null, platform = process.platform) {
  if (ready || noted || !version || !hasReachedAppVersion(version, savedAgyMinimum(platform))) {
    return
  }
  noted = true
  await writeFile(readyFile(), `${JSON.stringify({ agyVersion: version })}\n`).catch(
    (error: unknown) => {
      noted = false
      console.warn('[antigravity] could not note that agy supports private logins:', error)
    }
  )
}
