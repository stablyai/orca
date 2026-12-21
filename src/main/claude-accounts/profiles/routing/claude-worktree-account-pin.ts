import { createHash } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  CLAUDE_INJECTED_CONFIG_DIR_ENV,
  CLAUDE_PROFILE_POINTER_ENV
} from '../../../../shared/agent-accounts/claude/claude-profile-routing'
import { writeFileDurable } from '../../../filesystem/durable-file-write'
import type { ClaudeProfileDescriptor } from '../claude-profile-paths'
import type { ClaudeEnvPatch } from '../../runtime-auth/environment'
import type { ClaudeRuntimeAuthPreparation } from '../../runtime-auth/runtime-auth-types'
import { claudeProfileMissing } from './claude-profile-launch-errors'
import {
  isDirectoryAsync,
  prepareClaudeProfileForLaunch
} from './claude-profile-launch-preparation'
import type { ClaudeProfileRouter } from './claude-profile-router'

type PinRouter = Pick<
  ClaudeProfileRouter,
  | 'pointerPath'
  | 'envReady'
  | 'describe'
  | 'setup'
  | 'savedAccount'
  | 'coveredBySystemDefault'
  | 'systemDefaultHome'
  | 'args'
>

/** A worktree pinned to a saved account keeps it whatever the selection becomes (#9496). */
export function pinnedClaudeProfile(
  router: Pick<ClaudeProfileRouter, 'args' | 'savedAccount' | 'describe'>,
  worktreeId: string | undefined
): ClaudeProfileDescriptor | null {
  const pins = router.args.getSettings().claudeAccountPinsByWorktree
  const accountId = worktreeId ? pins?.[worktreeId] : undefined
  return accountId && router.savedAccount(accountId) ? router.describe(accountId) : null
}

/** A pinned worktree's launch, or null to follow the selection: its own folder, or System default when that login covers it. */
export async function preparePinnedClaudeLaunch(
  router: PinRouter,
  worktreeId: string | undefined
): Promise<ClaudeRuntimeAuthPreparation | null> {
  const pinned = pinnedClaudeProfile(router, worktreeId)
  if (!pinned) {
    return null
  }
  await router.envReady
  const own = router.coveredBySystemDefault(pinned.accountId) ? null : pinned
  if (own) {
    await prepareClaudeProfileForLaunch(
      own,
      (value) => router.setup.setUp(value),
      router.args.refreshWaitMs
    )
    if (!(await isDirectoryAsync(own.home))) {
      throw claudeProfileMissing()
    }
  }
  return {
    configDir: own?.home ?? router.systemDefaultHome(),
    runtime: 'host',
    wslDistro: null,
    wslLinuxConfigDir: null,
    envPatch: own
      ? { CLAUDE_CONFIG_DIR: own.home, [CLAUDE_INJECTED_CONFIG_DIR_ENV]: own.home }
      : {},
    provenance: own ? `profile:${own.accountId}` : 'system'
  }
}

/**
 * Each pinned worktree's terminals read their own pointer file (empty is System default), so moving
 * the selection pointer never reaches them. Writes are async and run in order per pointer; a spawn
 * awaits `ready` so its Claude never reads a pointer that is missing or names an older pin.
 */
export class PinnedClaudePointers {
  private readonly writes = new Map<string, Promise<void>>()

  constructor(private readonly router: PinRouter) {}

  path(worktreeId: string): string {
    const name = createHash('sha256').update(worktreeId).digest('hex').slice(0, 32)
    return join(dirname(this.router.pointerPath), 'worktrees', name)
  }

  /** Resolves once this worktree's pointer names its current pin; at once when it has none. */
  ready(worktreeId: string | undefined): Promise<void> {
    const pinned = pinnedClaudeProfile(this.router, worktreeId)
    return pinned && worktreeId ? this.write(this.path(worktreeId), this.content(pinned)) : done
  }

  /** Republish every pin, after pins or account logins change. */
  publishAll(): Promise<void> {
    const pins = this.router.args.getSettings().claudeAccountPinsByWorktree ?? {}
    return Promise.all(Object.keys(pins).map((worktreeId) => this.ready(worktreeId))).then(
      () => undefined
    )
  }

  private content(pinned: ClaudeProfileDescriptor): string {
    return this.router.coveredBySystemDefault(pinned.accountId) ? '' : pinned.home
  }

  private write(path: string, content: string): Promise<void> {
    const previous = this.writes.get(path) ?? done
    const run = previous.then(async () => {
      if ((await readFile(path, 'utf8').catch(() => null)) === content) {
        return
      }
      await mkdir(dirname(path), { recursive: true, mode: 0o700 })
      await writeFileDurable(`${path}.${process.pid}.tmp`, path, content, 0o600)
    })
    // A failed write must not wedge later ones; the awaiting spawn still sees its error.
    const settled = run.catch(() => {})
    this.writes.set(path, settled)
    void settled.then(() => this.writes.get(path) === settled && this.writes.delete(path))
    return run
  }
}

const done = Promise.resolve()

/** The env of a pinned worktree's terminal; its pointer is written by `PinnedClaudePointers.ready`. */
export function pinnedClaudeTerminalEnv(
  router: PinRouter & { pinnedPointers: PinnedClaudePointers },
  base: ClaudeEnvPatch,
  worktreeId: string | undefined
): ClaudeEnvPatch | null {
  const pinned = pinnedClaudeProfile(router, worktreeId)
  if (!pinned || !worktreeId) {
    return null
  }
  router.setup.setUpInBackground(pinned)
  return { ...base, [CLAUDE_PROFILE_POINTER_ENV]: router.pinnedPointers.path(worktreeId) }
}
