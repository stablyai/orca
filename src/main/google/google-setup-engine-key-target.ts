import { stat } from 'node:fs/promises'
import { googleSetupAwaitsKey, type GoogleSetupRun } from '../../shared/google/google-setup-run'
import { googleKeyFileStamp } from './google-key-download-watch'

export const ENGINE_UNWATCHABLE_REASON =
  "Orca can't watch this server's Downloads folder for the downloaded key. Use Import a key file instead."

export const isOnClientStep = (run: GoogleSetupRun): boolean =>
  run.steps.client?.status === 'active' || run.steps.client?.status === 'needs-user'

export const sameEngineKeyTarget = (a: GoogleSetupRun | undefined, b: GoogleSetupRun): boolean =>
  Boolean(a && a.id === b.id && a.browserPageId === b.browserPageId && a.projectId === b.projectId)

export const runStillAwaitsKey = (
  runs: readonly GoogleSetupRun[],
  target: GoogleSetupRun
): boolean =>
  runs.some(
    (r) =>
      r.id === target.id &&
      r.botId === target.botId &&
      r.projectId === target.projectId &&
      googleSetupAwaitsKey(r)
  )

export const keyFileIdentity = async (filePath: string): Promise<string | null> => {
  const info = await stat(filePath).catch(() => null)
  return info?.isFile() ? googleKeyFileStamp(info) : null
}

export async function pickEngineKeyTarget(
  liveRuns: readonly GoogleSetupRun[],
  projectId: string | undefined,
  reportRefusal: (run: GoogleSetupRun, reason: string) => Promise<void>,
  reportSoleClient: (runs: readonly GoogleSetupRun[], reason: string) => Promise<void>
): Promise<GoogleSetupRun | null> {
  if (!projectId) {
    await reportSoleClient(liveRuns, "the downloaded key doesn't name a Google Cloud project.")
    return null
  }
  const exact = liveRuns.filter((run) => run.projectId === projectId)
  if (exact.length === 1) {
    return exact[0]
  }
  if (exact.length > 1) {
    const msg = `more than one setup is waiting on project ${projectId}.`
    await Promise.all(exact.filter(isOnClientStep).map((r) => reportRefusal(r, msg)))
    return null
  }
  const clientRuns = liveRuns.filter(isOnClientStep)
  if (clientRuns.length === 1) {
    const [only] = clientRuns
    await reportRefusal(
      only,
      only.projectId
        ? `the key is for project ${projectId}, not ${only.projectId}.`
        : "this setup hasn't recorded a Google Cloud project ID yet."
    )
  }
  return null
}
