import * as z from 'zod'
import {
  isPrereleaseAppVersion,
  isValidAppVersion
} from '../../../../../src/shared/app-lifecycle/identity/app-version'
import { errorMessage } from '../../../../../src/shared/errors/error-message'
import type { RemoteServerUpdaterSnapshot } from '../../../../../src/shared/remote-runtime/host-catalog/remote-server-update'
import type { UpdateCheckOptions } from '../../../../../src/shared/updater/update-status-types'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { updaterCheck } from './host-orca-update-operations'

const LATEST_RELEASE_URL = 'https://api.github.com/repos/stablyai/orca/releases/latest'
const LATEST_RELEASE_TIMEOUT_MS = 10_000

const latestReleaseSchema = z.looseObject({ tag_name: z.string() })

async function newestOrcaReleaseTag(): Promise<string | null> {
  const abort = new AbortController()
  const timer = setTimeout(() => abort.abort(), LATEST_RELEASE_TIMEOUT_MS)
  try {
    const reply = await fetch(LATEST_RELEASE_URL, { signal: abort.signal })
    const release = latestReleaseSchema.safeParse(reply.ok ? await reply.json() : null)
    const tag = release.success ? release.data.tag_name : ''
    return isValidAppVersion(tag) && !isPrereleaseAppVersion(tag) ? tag : null
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

/** Asks the computer to look for an update. Servers up to 1.4.328 only look for a version they are
 *  given, so for those the phone finds the newest one itself. */
export async function checkHostUpdater(
  client: RpcClient,
  options: UpdateCheckOptions = {}
): Promise<RemoteServerUpdaterSnapshot> {
  const check = async (params: UpdateCheckOptions) =>
    updaterCheck.interpret(await updaterCheck.request(client, params))
  try {
    return await check(options)
  } catch (error) {
    if (options.targetTag || errorMessage(error) !== 'remote_update_manual_required') {
      throw error
    }
    const targetTag = await newestOrcaReleaseTag()
    if (!targetTag) {
      throw error
    }
    return await check({ targetTag })
  }
}
