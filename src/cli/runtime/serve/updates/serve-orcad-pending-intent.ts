/** The server asks for a cutover by leaving an intent and exiting cleanly; anything else that ends it is a failed install the next server must report. */
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { SINGLE_INSTANCE_ALREADY_RUNNING_EXIT_CODE } from '#shared/app-lifecycle/launch/single-instance-exit-code'
import { compareAppVersions, isValidAppVersion } from '#shared/app-lifecycle/identity/app-version'
import {
  orcadPendingActivationPath,
  orcadUpdateNoticePath,
  parseOrcadPendingActivationIntent,
  parseOrcadUpdateFailureNotice,
  type OrcadPendingActivationIntent,
  type OrcadUpdateFailureNotice
} from '#shared/remote-runtime/serve-supervisor/orcad-supervised-update-handoff'

export type ServeChildExit = {
  pid: number | null
  code: number | null
  signal: NodeJS.Signals | null
}

function isProcessGone(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return false
  } catch (error) {
    return error instanceof Error && 'code' in error && error.code === 'ESRCH'
  }
}

export async function writeOrcadUpdateFailureNotice(
  userDataPath: string,
  targetVersion: string,
  message: string
): Promise<void> {
  const path = orcadUpdateNoticePath(userDataPath)
  const tempPath = `${path}.${process.pid}.tmp`
  const notice: OrcadUpdateFailureNotice = {
    schemaVersion: 1,
    failurePhase: 'install',
    targetVersion,
    message,
    failedAt: new Date().toISOString()
  }
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  await writeFile(tempPath, `${JSON.stringify(notice, null, 2)}\n`, { mode: 0o600 })
  await rename(tempPath, path)
}

export function clearOrcadUpdateFailureNotice(userDataPath: string): Promise<void> {
  return rm(orcadUpdateNoticePath(userDataPath), { force: true })
}

/** Asks for the same update again with the Node build, on behalf of the server that has already exited. */
export async function writePendingOrcadActivationIntent(
  userDataPath: string,
  intent: OrcadPendingActivationIntent
): Promise<void> {
  const path = orcadPendingActivationPath(userDataPath)
  const tempPath = `${path}.${process.pid}.tmp`
  await writeFile(tempPath, `${JSON.stringify(intent, null, 2)}\n`, { mode: 0o600 })
  await rename(tempPath, path)
}

export function consumePendingOrcadActivationIntent(userDataPath: string): Promise<void> {
  return rm(orcadPendingActivationPath(userDataPath), { force: true })
}

/** The notice lands before the intent goes, so a crash between the two reports the failure again rather than never. */
export async function refusePendingOrcadActivationIntent(
  userDataPath: string,
  intent: Pick<OrcadPendingActivationIntent, 'candidateAppVersion'>,
  why: string
): Promise<void> {
  await writeOrcadUpdateFailureNotice(
    userDataPath,
    intent.candidateAppVersion,
    `Update to ${intent.candidateAppVersion} was not installed: ${why}`
  )
  await consumePendingOrcadActivationIntent(userDataPath)
}

/** A request whose server is gone is stale; while that server lives, its supervisor may still act on it. */
async function refuseAbandonedIntent(
  userDataPath: string,
  intent: OrcadPendingActivationIntent
): Promise<void> {
  if (isProcessGone(intent.incumbentPid)) {
    await refusePendingOrcadActivationIntent(
      userDataPath,
      intent,
      'the server that requested it stopped first.'
    )
  }
}

async function readFailureNotice(
  userDataPath: string
): Promise<ReturnType<typeof parseOrcadUpdateFailureNotice>> {
  const raw = await readFile(orcadUpdateNoticePath(userDataPath), 'utf8').catch(() => null)
  return raw === null ? null : parseOrcadUpdateFailureNotice(raw)
}

/** Run before a server starts, because a server reads the failure notice only once, at startup. */
export async function settleOrcadUpdateFailureNotice(
  userDataPath: string,
  baseAppVersion: string
): Promise<void> {
  const raw = await readFile(orcadPendingActivationPath(userDataPath), 'utf8').catch(() => null)
  const intent = raw === null ? null : parseOrcadPendingActivationIntent(raw)
  if (intent) {
    await refuseAbandonedIntent(userDataPath, intent)
  }
  const target = (await readFailureNotice(userDataPath))?.targetVersion
  // A manual install that reached the requested version leaves no failure to report.
  if (
    target &&
    isValidAppVersion(target) &&
    isValidAppVersion(baseAppVersion) &&
    compareAppVersions(baseAppVersion, target) >= 0
  ) {
    await clearOrcadUpdateFailureNotice(userDataPath)
  }
}

/** Reports a cutover that recovery undid, unless that same cutover already left its own, more exact reason. */
export async function reportUndoneOrcadActivation(
  userDataPath: string,
  undone: { candidateAppVersion: string; startedAt: string }
): Promise<void> {
  const notice = await readFailureNotice(userDataPath)
  if (
    notice?.targetVersion === undone.candidateAppVersion &&
    Date.parse(notice.failedAt) >= Date.parse(undone.startedAt)
  ) {
    await consumePendingOrcadActivationIntent(userDataPath)
    return
  }
  await refusePendingOrcadActivationIntent(
    userDataPath,
    undone,
    'it was interrupted before the new server took over.'
  )
}

/** Honors an intent only for the exact server that wrote it and then exited cleanly by itself. */
export async function claimPendingOrcadActivationIntent(options: {
  userDataPath: string
  exit: ServeChildExit
  isStopped: () => boolean
}): Promise<
  | { kind: 'intent'; intent: OrcadPendingActivationIntent }
  | { kind: 'none' }
  | { kind: 'interrupted' }
> {
  const { userDataPath, exit } = options
  // A standby child that lost the profile lock never owns the serving server's intent.
  if (exit.code === SINGLE_INSTANCE_ALREADY_RUNNING_EXIT_CODE) {
    return { kind: 'none' }
  }
  const raw = await readFile(orcadPendingActivationPath(userDataPath), 'utf8').catch(() => null)
  if (raw === null) {
    return { kind: 'none' }
  }
  const intent = parseOrcadPendingActivationIntent(raw)
  if (!intent) {
    // Unreadable, so there is no target version to report against.
    await consumePendingOrcadActivationIntent(userDataPath)
    return { kind: 'none' }
  }
  if (exit.pid !== intent.incumbentPid) {
    // Another server's request: stale once that server is gone, untouched while it may still act on it.
    await refuseAbandonedIntent(userDataPath, intent)
    return { kind: 'none' }
  }
  if (exit.signal || exit.code !== 0) {
    const how = exit.signal
      ? `was ended by ${exit.signal}`
      : `exited with code ${String(exit.code)}`
    await refusePendingOrcadActivationIntent(
      userDataPath,
      intent,
      `the server ${how} before the cutover.`
    )
    return { kind: 'none' }
  }
  if (options.isStopped()) {
    await refusePendingOrcadActivationIntent(
      userDataPath,
      intent,
      'the server was stopped before the cutover.'
    )
    return { kind: 'interrupted' }
  }
  return { kind: 'intent', intent }
}
