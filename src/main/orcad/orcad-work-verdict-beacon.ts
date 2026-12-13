// Orca Cloud only: publish orcad's work verdict to a file the control plane reads from inside the
// VM. With the laptop closed nobody polls orcad.workVerdict, yet a busy agent must keep the sandbox
// up and an idle one must still go to sleep; the control plane's cron decides from this file.
import { mkdir, rename, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { OrcadWorkVerdict } from '../../shared/hosted-sandbox/hosted-session-events'
import type { RuntimeRpcClientActivity } from '../runtime/rpc/server/runtime-rpc'
import { readOrcadWorkVerdict } from './orcad-work-verdict'

// orcad wires the probes and starts the beacon together.
export { installOrcadWorkProbes } from './orcad-work-verdict'

export const WORK_VERDICT_BEACON_INTERVAL_MS = 60_000

/** Same path as WORK_VERDICT_FILE in cloud/apps/sandbox-control/src/vm-activity.ts. */
export function workVerdictBeaconPath(home = homedir()): string {
  return join(home, '.orca-sandbox', 'work-verdict.json')
}

/**
 * Whether anyone is using this sandbox through orcad: a client (desktop, phone, CLI) holds a connection
 * or a request now, else when one last did. The control plane sleeps a quiet sandbox nobody has used
 * for a couple of minutes (sandbox-control vm-activity.ts rule e); an attached desktop polls every 30 s.
 */
export type BeaconClientFacts = { clientConnected: boolean; clientAt: number | null }

export function beaconClientFacts(activity: RuntimeRpcClientActivity, now: number): BeaconClientFacts {
  const clientConnected = activity.openConnections > 0 || activity.requestsInFlight > 0
  return {
    clientConnected,
    clientAt: clientConnected ? now : activity.lastRequestAt > 0 ? activity.lastRequestAt : null
  }
}

export async function writeWorkVerdictBeacon(
  path: string,
  verdict: OrcadWorkVerdict & Partial<BeaconClientFacts>,
  now = Date.now()
): Promise<void> {
  await mkdir(join(path, '..'), { recursive: true })
  const tmp = `${path}.tmp`
  await writeFile(tmp, `${JSON.stringify({ ...verdict, at: now })}\n`, 'utf8')
  await rename(tmp, path)
}

/** Starts the beacon when this orcad serves an Orca Cloud sandbox (ORCA_SANDBOX_ID is set). */
export function startOrcadWorkVerdictBeacon(
  readLatestInputAt: () => number | null,
  env: NodeJS.ProcessEnv = process.env,
  readVerdict: () => Promise<OrcadWorkVerdict> = () => readOrcadWorkVerdict(readLatestInputAt()),
  /** Without it the beacon carries no client facts, and the control plane never applies rule (e). */
  readClientActivity?: () => RuntimeRpcClientActivity
): () => void {
  if (!env.ORCA_SANDBOX_ID) {
    return () => {}
  }
  const path = workVerdictBeaconPath()
  const beat = (): void => {
    void readVerdict()
      .then((verdict) => {
        const now = Date.now()
        const clients = readClientActivity ? beaconClientFacts(readClientActivity(), now) : {}
        return writeWorkVerdictBeacon(path, { ...verdict, ...clients }, now)
      })
      .catch(() => undefined)
  }
  beat()
  const timer = setInterval(beat, WORK_VERDICT_BEACON_INTERVAL_MS)
  timer.unref?.()
  return () => clearInterval(timer)
}
