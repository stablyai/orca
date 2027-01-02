import { isRestoreSpawnIntent } from '../../../shared/terminal/pty/admission/spawn-admission-contract'

export type DaemonLaunchIntentFields = {
  isManagedWorkspace?: boolean
  isResumeOrRestore?: boolean
  trustedRecoveryShell?: boolean
}

export function pickDaemonLaunchIntentFields(
  source: DaemonLaunchIntentFields
): DaemonLaunchIntentFields {
  return {
    ...(typeof source.isManagedWorkspace === 'boolean'
      ? { isManagedWorkspace: source.isManagedWorkspace }
      : {}),
    ...(typeof source.isResumeOrRestore === 'boolean'
      ? { isResumeOrRestore: source.isResumeOrRestore }
      : {}),
    ...(typeof source.trustedRecoveryShell === 'boolean'
      ? { trustedRecoveryShell: source.trustedRecoveryShell }
      : {})
  }
}

export function resolveDaemonLaunchIntent(
  payload: DaemonLaunchIntentFields & {
    spawnIntent?: unknown
    agentSessionEnsure?: unknown
  }
): DaemonLaunchIntentFields {
  const isManagedWorkspace =
    payload.isManagedWorkspace === true || Boolean(payload.agentSessionEnsure)
      ? true
      : payload.isManagedWorkspace === false
        ? false
        : undefined
  const isResumeOrRestore =
    payload.isResumeOrRestore === true || isRestoreSpawnIntent(payload.spawnIntent)
      ? true
      : payload.isResumeOrRestore === false
        ? false
        : undefined
  const trustedRecoveryShell =
    payload.trustedRecoveryShell === true &&
    !isManagedWorkspace &&
    !isResumeOrRestore &&
    !payload.agentSessionEnsure
      ? true
      : payload.trustedRecoveryShell === false
        ? false
        : undefined
  return pickDaemonLaunchIntentFields({
    isManagedWorkspace,
    isResumeOrRestore,
    trustedRecoveryShell
  })
}
