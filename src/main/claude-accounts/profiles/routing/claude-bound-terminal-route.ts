import { mkdirSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import {
  CLAUDE_INJECTED_CONFIG_DIR_ENV,
  CLAUDE_PROFILE_POINTER_ENV
} from '../../../../shared/agent-accounts/claude/claude-profile-routing'
import { writeFileAtomically } from '../../../filesystem/atomic-file-publication'
import type { ClaudeRuntimeAuthPreparation } from '../../runtime-auth/runtime-auth-types'
import type { ClaudeEnvPatch } from '../../runtime-auth/environment'
import { installedClaudeAccountBinding } from '../../selection/claude-workspace-account-binding'
import type { ClaudeAccountSelectionTarget } from '../../selection/runtime-selection'
import { CLAUDE_BOUND_POINTER_REFUSED, claudeBoundPointerPath } from '../claude-profile-paths'
import { getClaudeProfileRouter } from './claude-profile-installed-router'
import { claudeAccountBindingUnavailable } from './claude-profile-launch-errors'

/** A terminal in a project bound to a Claude account: its environment and, for a direct `claude`
 *  launch, the auth preparation that replaces the selection's. */
export type ClaudeBoundTerminalRoute = {
  envPatch: ClaudeEnvPatch
  preparation: ClaudeRuntimeAuthPreparation
  /** Settles when the account's folder is set up; a direct claude launch must wait for it, since
   *  a refused setup can leave the account on shared history. Rejects for a removed account. */
  ready: Promise<void>
}

function writeBoundPointer(pointer: string, contents: string): void {
  mkdirSync(dirname(pointer), { recursive: true, mode: 0o700 })
  writeFileAtomically(pointer, contents, { mode: 0o600 })
}

function readBoundPointer(pointer: string): string | null {
  try {
    return readFileSync(pointer, 'utf8')
  } catch {
    return null
  }
}

/** Null leaves the terminal on the selection: no binding, no router, or a WSL session, which a host
 *  account folder cannot serve. Never checks the login: a signed-out account must not stop a
 *  terminal opening, and Claude asks to sign in there instead of running another account. */
export function claudeBoundTerminalRoute(
  worktreeId: string | undefined,
  target: ClaudeAccountSelectionTarget | undefined,
  wslDistro: string | null
): ClaudeBoundTerminalRoute | null {
  const binding = installedClaudeAccountBinding(worktreeId)
  const router = getClaudeProfileRouter()
  if (!binding || !router || target?.runtime === 'wsl' || wslDistro) {
    return null
  }
  const { accountId } = binding
  const home = router.accountHome(accountId)
  // Why a pointer of its own: the shell function then strips another account's OAuth token, and a
  // `claude` typed before setup succeeds, or after the account is removed, refuses to run.
  const pointer = claudeBoundPointerPath(dirname(router.pointerPath), accountId)
  if (readBoundPointer(pointer) !== home) {
    writeBoundPointer(pointer, CLAUDE_BOUND_POINTER_REFUSED)
  }
  // Why not awaited here: setup can take seconds, and a plain shell opens either way.
  const ready = router.savedAccount(accountId)
    ? router.prepareAccount(accountId, 'launch').then(() => writeBoundPointer(pointer, home))
    : Promise.reject(claudeAccountBindingUnavailable())
  ready.catch((error: unknown) => {
    writeBoundPointer(pointer, CLAUDE_BOUND_POINTER_REFUSED)
    console.warn('[claude-profile] Could not set up the project Claude account:', error)
  })
  const envPatch: ClaudeEnvPatch = {
    [CLAUDE_PROFILE_POINTER_ENV]: pointer,
    CLAUDE_CONFIG_DIR: home,
    [CLAUDE_INJECTED_CONFIG_DIR_ENV]: home
  }
  return {
    envPatch,
    preparation: {
      configDir: home,
      runtime: 'host',
      wslDistro: null,
      wslLinuxConfigDir: null,
      envPatch,
      provenance: `profile:${accountId}`
    },
    ready
  }
}
