import { isClaudeLaunchCommand } from '../../pty/host-env/fresh-spawn-routing'
import { claudePinnedLaunchError } from '../../../shared/claude/claude-pinned-launch-error'
import {
  markClaudePtySpawnedOnActiveAccount,
  markPinnedClaudePtySpawned
} from '../../claude-accounts/claude-pinned-pty-registry'
import { ACTIVE_CLAUDE_ACCOUNT } from '../../../shared/claude/project-claude-account-preference'
import { applyClaudeLaunchPreparation } from '../../claude-accounts/runtime-auth/environment'
import { deleteEnvKey } from '../../pty/environment/delete-env-key'
import type { PrepareClaudeAuth } from '../../pty/host-env/types'
import type { ClaudeRuntimeAuthPreparation } from '../../claude-accounts/runtime-auth/runtime-auth-types'
import type { ClaudeAccountSelectionTarget } from '../../claude-accounts/selection/runtime-selection'

type ClaudeLaunchShape = {
  preAdoptedStablePane: boolean
  connectionId?: string | null
  command?: string
  launchAgent?: string
}

export function isFreshClaudeLaunch(
  launch: ClaudeLaunchShape,
  pinnedAccountId: string | undefined,
  options?: { trustLaunchAgent?: boolean }
): boolean {
  if (launch.preAdoptedStablePane || launch.connectionId) {
    return false
  }
  // Why: a wait-for-setup launch types a setup gate, not `claude`; for a pinned launch the agent id is the proof.
  return (
    isClaudeLaunchCommand(launch.command) ||
    ((Boolean(pinnedAccountId) || Boolean(options?.trustLaunchAgent)) &&
      launch.launchAgent === 'claude')
  )
}

export async function preparePinnableClaudeAuth(
  prepare: PrepareClaudeAuth | undefined,
  target: ClaudeAccountSelectionTarget,
  pinnedAccountId: string | undefined
): Promise<ClaudeRuntimeAuthPreparation | null> {
  if (!prepare) {
    if (pinnedAccountId) {
      throw new Error('This Orca runtime cannot prepare Claude accounts for pinned launches.')
    }
    return null
  }
  if (!pinnedAccountId) {
    return prepare(target)
  }
  const claudeAuth = await prepare(target, { accountId: pinnedAccountId })
  // Why: the selected account's path (`profile:<id>`) also honours the request; no other may run.
  if (
    claudeAuth.provenance !== `profile:${pinnedAccountId}:pinned` &&
    claudeAuth.provenance !== `profile:${pinnedAccountId}`
  ) {
    throw claudePinnedLaunchError(
      'provenance',
      'Orca could not prepare the requested Claude account for this launch. Check `orca account list` and retry.'
    )
  }
  return claudeAuth
}

// Why skip reattaches: the running Claude keeps the account it started on, whatever this launch resolved.
export function markClaudePtySpawnedForAuth(
  pty: { id: string; isReattach?: boolean },
  claudeAuth: ClaudeRuntimeAuthPreparation | null,
  requestedAccountId?: unknown
): void {
  if (pty.isReattach === true) {
    return
  }
  if (claudeAuth?.pinnedAccountId) {
    markPinnedClaudePtySpawned(pty.id, claudeAuth.pinnedAccountId)
  } else if (requestedAccountId === ACTIVE_CLAUDE_ACCOUNT) {
    markClaudePtySpawnedOnActiveAccount(pty.id)
  }
}

const SECURE_STORAGE_DIR_ENV = 'CLAUDE_SECURESTORAGE_CONFIG_DIR'

export function withClaudeAuthSpawnEnv(
  env: Record<string, string> | undefined,
  claudeAuth: ClaudeRuntimeAuthPreparation | null
): Record<string, string> | undefined {
  if (!claudeAuth) {
    return env
  }
  const next: Record<string, string | undefined> = { ...env }
  if (claudeAuth.provenance.startsWith('profile:')) {
    deleteEnvKey(next, SECURE_STORAGE_DIR_ENV)
  }
  applyClaudeLaunchPreparation(next, claudeAuth)
  return Object.fromEntries(
    Object.entries(next).filter((entry): entry is [string, string] => entry[1] !== undefined)
  )
}

export function claudeAuthEnvToDelete(claudeAuth: ClaudeRuntimeAuthPreparation | null): string[] {
  if (!claudeAuth) {
    return []
  }
  if (!claudeAuth.provenance.startsWith('profile:')) {
    return []
  }
  return [
    'CLAUDE_CODE_OAUTH_TOKEN',
    ...(claudeAuth.envPatch[SECURE_STORAGE_DIR_ENV] ? [] : [SECURE_STORAGE_DIR_ENV])
  ]
}
