// Restored tunnels bypass SSH connect; perform its update check once per server/session in the background.
import type { SshManagedServerUpdateNote, SshTarget } from '#shared/remote-runtime/ssh/ssh-types'
import {
  checkManagedServerUpdate,
  type ManagedServerUpdateDeps
} from '../../../ssh/host-server/managed-server-update-check'
import {
  recheckFencedManagedServer,
  scheduleManagedServerFenceRecheck
} from '../../../ssh/host-server/managed-server-fence-recheck'
import type { OrcadManagedServing } from '../orcad-managed-serving'
import { trackManagedOrcadStart } from '../orcad-managed-start-tracking'

export type ManagedOrcadRestoreUpdateDeps = ManagedServerUpdateDeps & {
  target: (environmentId: string) => SshTarget | null
  ensureServing: (environmentId: string) => Promise<OrcadManagedServing>
  /** False once the host disconnected or another server took its place. */
  stillConnected: (target: SshTarget, environmentId: string) => boolean
  publish: (
    target: SshTarget,
    environmentId: string,
    phase: 'updating' | 'settled',
    note?: SshManagedServerUpdateNote
  ) => void
}

const checked = new Set<string>()

export function updateManagedOrcadOnRestore(
  environmentId: string,
  createDeps: () => ManagedOrcadRestoreUpdateDeps
): Promise<void> | null {
  if (checked.has(environmentId)) {
    return null
  }
  checked.add(environmentId)
  let deps: ManagedOrcadRestoreUpdateDeps
  let target: SshTarget | null
  try {
    deps = createDeps()
    target = deps.target(environmentId)
  } catch (error) {
    console.warn('[ssh] Update check on tunnel restore skipped:', error)
    return null
  }
  if (!target) {
    return null
  }
  return checkManagedServerUpdate(target, environmentId, deps, () =>
    deps.publish(target, environmentId, 'updating')
  ).then(
    ({ note, fenceBusy, interrupted }) => {
      deps.publish(target, environmentId, 'settled', note)
      if (fenceBusy || interrupted) {
        scheduleManagedServerFenceRecheck(target.id, {
          stillCurrent: () => deps.stillConnected(target, environmentId),
          recheck: () => recheckFencedManagedServer(target, environmentId, deps),
          publish: ({ update, serving }) => {
            // The next call reports a server that stopped.
            if (!serving) {
              deps.publish(target, environmentId, 'settled', update)
            }
          }
        })
      }
    },
    (error: unknown) => {
      console.warn('[ssh] Update check on tunnel restore failed:', error)
    }
  )
}

const redeploying = new Map<string, Promise<boolean>>()

/** Coalesce redeploys after peer stops; unlike restore checks, these must remain retryable all session. */
export function redeployStoppedManagedOrcad(
  environmentId: string,
  createDeps: () => ManagedOrcadRestoreUpdateDeps
): Promise<boolean> {
  let attempt = redeploying.get(environmentId)
  if (!attempt) {
    attempt = runRedeploy(environmentId, createDeps).finally(() =>
      redeploying.delete(environmentId)
    )
    redeploying.set(environmentId, attempt)
    trackManagedOrcadStart(environmentId, attempt)
  }
  return attempt
}

async function runRedeploy(
  environmentId: string,
  createDeps: () => ManagedOrcadRestoreUpdateDeps
): Promise<boolean> {
  try {
    const deps = createDeps()
    const target = deps.target(environmentId)
    if (!target) {
      return false
    }
    const { note, reason } = await checkManagedServerUpdate(target, environmentId, deps, () =>
      deps.publish(target, environmentId, 'updating')
    )
    deps.publish(target, environmentId, 'settled', note)
    return reason === 'updated'
  } catch (error) {
    console.warn('[ssh] Could not redeploy a stopped managed Orca server:', error)
    return false
  }
}
