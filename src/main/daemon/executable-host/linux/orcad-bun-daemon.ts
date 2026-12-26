/** Decides whether a Bun server runs its terminals on Bun or on the Node build beside it. */
import { randomUUID } from 'node:crypto'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { errorMessage } from '../../../../shared/errors/error-message'
import { isFileMissing } from '../../../../shared/errors/errno-code'
import {
  isOrcadBunDaemonOn,
  ORCAD_BUN_DAEMON_FAILURE_FILENAME,
  ORCAD_BUN_DAEMON_SWITCH_FILENAME,
  parseOrcadBunDaemonFailure,
  type OrcadBunDaemonFailure,
  type OrcadBunDaemonFailureReason
} from '../../../../shared/remote-runtime/orcad-distribution/orcad-bun-daemon-switch'
import { isBunAotExecutable } from '../../../../shared/runtime/bun-compiled-executable'
import { readSystemBootId } from '../../../system/system-boot'
import { parseDaemonPidFile } from '../../endpoint/identity/daemon-pid-file-parse'
import type { OnIncumbentReplacedCallback } from '../../launch/daemon-spawner-types'
import { getDaemonEntryPath, type DaemonEntryFileName } from '../../launch/daemon-launch-paths'
import { daemonMayStillRunFromPidRecord } from '../../launch/daemon-legacy-process-liveness'
import {
  resolveNodePartnerDaemonHost,
  type NodePartnerDaemonHost
} from './orcad-node-partner-daemon'

/** `1` or `0` replaces the host's switch, for tests and support. */
const SERVER_BUN_DAEMON_ENV = 'ORCA_SERVER_BUN_DAEMON'

export type ServerDaemonHost = {
  entryPath: string
  /** Runs the daemon now. */
  nodePartnerExecPath?: string
  /** Takes over when the Bun daemon does not start. */
  nodeFallback?: NodePartnerDaemonHost
}

/** Kept in memory too: a full disk must not send the next launch back to a daemon that just failed. */
let failedThisRun = false

/** Null off Bun servers and without a Node partner, where the launcher's own daemon is the only one. */
export async function resolveServerDaemonHost(
  entryFileName: DaemonEntryFileName = 'daemon-entry.js',
  pidPath: string
): Promise<ServerDaemonHost | null> {
  const partner = await resolveNodePartnerDaemonHost(entryFileName)
  if (!partner) {
    return null
  }
  const onNode = { entryPath: partner.entryPath, nodePartnerExecPath: partner.execPath }
  // The provider relay is not measured on Bun here, so it stays on Node.
  if (entryFileName !== 'daemon-entry.js' || !isBunAotExecutable() || !(await mayRunOnBun())) {
    return onNode
  }
  const entryPath = getDaemonEntryPath(entryFileName)
  if (await crashedOnBun(pidPath, entryPath)) {
    await noteServerBunDaemonFailure('crashed')
    return onNode
  }
  return { entryPath, nodeFallback: partner }
}

type NodeDaemonHost = { entryPath: string; nodePartnerExecPath: string; nodeFallback: undefined }

/** The host to use after a Bun daemon failed; null when it was not one this server ran on Bun. */
export async function nodeHostAfter(
  reason: OrcadBunDaemonFailureReason,
  server: Pick<ServerDaemonHost, 'nodeFallback'> | null
): Promise<NodeDaemonHost | null> {
  if (!server?.nodeFallback) {
    return null
  }
  await noteServerBunDaemonFailure(reason)
  const { entryPath, execPath } = server.nodeFallback
  return { entryPath, nodePartnerExecPath: execPath, nodeFallback: undefined }
}

/** Notices when replacing this server's Bun daemon meant killing one that no longer answered. */
export function watchForHang(
  server: ServerDaemonHost | null,
  replaceReason: unknown,
  onIncumbentReplaced?: OnIncumbentReplacedCallback
): {
  onIncumbentReplaced?: OnIncumbentReplacedCallback
  nodeHost: () => Promise<NodeDaemonHost | null>
} {
  if (!server?.nodeFallback || replaceReason) {
    return { onIncumbentReplaced, nodeHost: async () => null }
  }
  let hung = false
  return {
    onIncumbentReplaced: (owner, how) => {
      // Only a kill passes an owner without saying how it ended.
      hung ||= owner !== null && how === undefined
      onIncumbentReplaced?.(owner, how)
    },
    nodeHost: async () => (hung ? nodeHostAfter('hung', server) : null)
  }
}

/** The next daemon this build starts here runs on Node. */
async function noteServerBunDaemonFailure(reason: OrcadBunDaemonFailureReason): Promise<void> {
  failedThisRun = true
  console.warn(`[daemon] The Bun terminal daemon failed (${reason}); this host uses Node for it`)
  const failure: OrcadBunDaemonFailure = {
    schemaVersion: 1,
    bun: slotName(),
    reason,
    at: Date.now()
  }
  const path = join(slotRoot(), ORCAD_BUN_DAEMON_FAILURE_FILENAME)
  const temporary = `${path}.${randomUUID()}.tmp`
  try {
    await writeFile(temporary, `${JSON.stringify(failure)}\n`, { mode: 0o600 })
    await rename(temporary, path)
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => {})
    console.warn('[daemon] Could not save the terminal runtime choice:', errorMessage(error))
  }
}

const slotName = (): string => basename(dirname(process.execPath))
const slotRoot = (): string => dirname(dirname(process.execPath))

async function mayRunOnBun(): Promise<boolean> {
  const override = process.env[SERVER_BUN_DAEMON_ENV]
  if (failedThisRun || override === '0') {
    return false
  }
  try {
    const isOn =
      override === '1' ||
      isOrcadBunDaemonOn(await readFile(join(slotRoot(), ORCAD_BUN_DAEMON_SWITCH_FILENAME), 'utf8'))
    return isOn && !(await hasFailedHere())
  } catch {
    return false
  }
}

async function hasFailedHere(): Promise<boolean> {
  try {
    const raw = await readFile(join(slotRoot(), ORCAD_BUN_DAEMON_FAILURE_FILENAME), 'utf8')
    const failure = parseOrcadBunDaemonFailure(raw)
    return failure === null || failure.bun === slotName()
  } catch (error) {
    return !isFileMissing(error)
  }
}

/** A daemon that ends in order removes its record, so one left from this boot without a process crashed. */
async function crashedOnBun(pidPath: string, bunEntryPath: string): Promise<boolean> {
  try {
    const raw = await readFile(pidPath, 'utf8')
    const record = parseDaemonPidFile(raw)
    return (
      record?.entryPath === bunEntryPath &&
      record.bootId !== null &&
      record.bootId === (await readSystemBootId()) &&
      !(await daemonMayStillRunFromPidRecord(raw))
    )
  } catch {
    return false
  }
}
