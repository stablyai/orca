// The bot workspaces this computer opened after a takeover, and what a dropped connection to one
// means (WS-5): a revoke drops the session without any push, so before reconnecting, ask the
// connector for access. `no_takeover` means the takeover ended: close the session and say so.
// Access granted means a real drop: wake, re-pair and reconnect through the pairing recovery.
import type { CloudBotsResult } from '../../shared/cloud-bots-ipc/cloud-bots-ipc-contract'
import type { BotWorkspaceTarget } from './bot-workspace-open'
import type { BotWorkspaceStore, OwnedTarget } from './bot-workspace-store'

/** One access check per workspace in this window, however many calls fail at once. */
const CHECK_SPACING_MS = 30_000

type Grant = { ok: true; value: { grantId: string; pairingCode: string } }
type GrantRefusal = { ok: false; status?: number; error: string }

export type BotWorkspaceSessionsDeps = {
  /** C1 access for `wake`: whether the caller still holds the takeover. */
  checkAccess: (target: BotWorkspaceTarget) => Promise<CloudBotsResult<unknown>>
  /** Wake and a fresh single-device grant, each with its own assertion. */
  openGrant: (target: BotWorkspaceTarget) => Promise<Grant | GrantRefusal>
  /** Remembers opened workspaces across restarts. */
  store: BotWorkspaceStore
  /** The account and team now signed in ("user/org"), or null: a workspace belongs to one pair. */
  owner: () => string | null
  now?: () => number
}

/** What the cloud pairing recovery lends: it owns the saved servers and their re-pairing. */
export type BotWorkspaceRecoveryHooks = {
  /** Saved server per paired cloud sandbox (the cloud workspace bindings), read asynchronously. */
  environmentsBySandbox: () => Promise<ReadonlyMap<string, string>>
  /** Re-pairs the server through the cloud pairing recovery (which calls `grantFor`). */
  recover: (environmentId: string) => Promise<unknown>
  /** Drops the server's live transport so nothing keeps retrying the revoked pairing. */
  closeSession: (environmentId: string) => void | Promise<void>
  /** Tells the window: "Your takeover ended". */
  notifyEnded: (environmentId: string, target: BotWorkspaceTarget) => void
}

export function createBotWorkspaceSessions(deps: BotWorkspaceSessionsDeps) {
  const now = deps.now ?? Date.now
  // Every remembered workspace with the account and team that opened it; only the current pair's count.
  const targets = new Map<string, OwnedTarget>()
  const mine = (sandboxId: string): BotWorkspaceTarget | null => {
    const entry = targets.get(sandboxId)
    const owner = deps.owner()
    return entry && owner !== null && entry.owner === owner ? entry.target : null
  }
  // Read once at startup, well before any reconnect; entries remembered since then win.
  const loaded = deps.store
    .load()
    .then(async (saved) => {
      for (const [sandboxId, target] of saved) {
        if (!targets.has(sandboxId)) {
          targets.set(sandboxId, target)
        }
      }
      await refreshEnvironments()
    })
    .catch(() => undefined)
  const checkedAt = new Map<string, number>()
  const checking = new Map<string, Promise<void>>()

  // Saved server → bot sandbox, from the bindings the renderer writes right after pairing.
  const sandboxByEnvironment = new Map<string, string>()
  // Servers looked up and found not ours, until another workspace is opened.
  const notOurs = new Set<string>()
  const lookups = new Set<Promise<void>>()
  const refreshEnvironments = async (): Promise<void> => {
    const bindings = await recoveryHooks?.environmentsBySandbox().catch(() => null)
    for (const [sandboxId, environmentId] of bindings ?? []) {
      if (targets.has(sandboxId)) {
        sandboxByEnvironment.set(environmentId, sandboxId)
      }
    }
  }
  const targetFor = (environmentId: string): BotWorkspaceTarget | null => {
    const sandboxId = sandboxByEnvironment.get(environmentId)
    return sandboxId ? mine(sandboxId) : null
  }

  const ended = async (environmentId: string, target: BotWorkspaceTarget): Promise<void> => {
    for (const [sandboxId, entry] of targets) {
      // The same workspace's takeover and its kept old disks (`sandboxId`) end separately.
      if (
        entry.target.workspaceId === target.workspaceId &&
        (entry.target.sandboxId ?? null) === (target.sandboxId ?? null)
      ) {
        targets.delete(sandboxId)
        void deps.store.set(sandboxId, null).catch(() => undefined)
        for (const [environment, sandbox] of sandboxByEnvironment) {
          if (sandbox === sandboxId) {
            sandboxByEnvironment.delete(environment)
          }
        }
      }
    }
    await recoveryHooks?.closeSession(environmentId)
    recoveryHooks?.notifyEnded(environmentId, target)
  }

  const check = async (environmentId: string, target: BotWorkspaceTarget): Promise<void> => {
    const access = await deps.checkAccess(target)
    if (access.ok) {
      await recoveryHooks?.recover(environmentId)
      return
    }
    const { error } = access
    // Retryable while the takeover is still fencing; anything else transient waits for the next drop.
    if (error.code === 'takeover_not_active' && !error.retryable) {
      await ended(environmentId, target)
    }
  }

  const startCheck = (environmentId: string): Promise<void> | null => {
    const target = targetFor(environmentId)
    if (!target) {
      return null
    }
    const running = checking.get(environmentId)
    if (running) {
      return running
    }
    const last = checkedAt.get(environmentId)
    if (last !== undefined && now() - last < CHECK_SPACING_MS) {
      return null
    }
    checkedAt.set(environmentId, now())
    const run = check(environmentId, target)
      .catch(() => undefined)
      .finally(() => checking.delete(environmentId))
    checking.set(environmentId, run)
    return run
  }

  return {
    /** A takeover's workspace was opened on this computer. */
    remember(sandboxId: string, target: BotWorkspaceTarget): Promise<void> {
      const owner = deps.owner()
      if (owner === null) {
        return Promise.resolve()
      }
      targets.set(sandboxId, { target, owner })
      notOurs.clear()
      return deps.store.set(sandboxId, { target, owner }).catch(() => undefined)
    },

    /** Resolves once the workspaces remembered before this start are known. */
    ready(): Promise<void> {
      return loaded
    },

    /**
     * The pairing recovery's grant for a bot sandbox: wake and grant with assertions. A finished
     * takeover answers 403, which the recovery reads as access lost. Null for any other sandbox.
     */
    async grantFor(sandboxId: string): Promise<Grant | GrantRefusal | null> {
      await loaded
      const target = mine(sandboxId)
      return target ? deps.openGrant(target) : null
    },

    /** Any call or subscription to a server failed. Bot workspaces check access before reconnecting. */
    noteFailure(environmentId: string): Promise<void> | null {
      const target = targetFor(environmentId)
      if (!target) {
        // Not known yet (paired since the last read): look it up, then check if it is ours. The
        // ordinary recovery still handles this one failure, and routes bot sandboxes back here.
        if (targets.size > 0 && !notOurs.has(environmentId)) {
          notOurs.add(environmentId)
          const lookup = refreshEnvironments()
            .then(async () => {
              if (targetFor(environmentId)) {
                notOurs.delete(environmentId)
                await startCheck(environmentId)
              }
            })
            .finally(() => lookups.delete(lookup))
          lookups.add(lookup)
        }
        return null
      }
      return startCheck(environmentId)
    },

    /** Tests: resolves once every lookup and access check started so far has finished. */
    async idle(): Promise<void> {
      await Promise.all([...lookups, ...checking.values()])
    },

    /** The recovery found access lost for this sandbox: the takeover is over. */
    async accessLost(environmentId: string, sandboxId: string): Promise<boolean> {
      await loaded
      const target = mine(sandboxId)
      if (!target) {
        return false
      }
      await ended(environmentId, target)
      return true
    }
  }
}

export type BotWorkspaceSessions = ReturnType<typeof createBotWorkspaceSessions>

let installed: BotWorkspaceSessions | null = null
let recoveryHooks: BotWorkspaceRecoveryHooks | null = null

/** Set once by the cloud pairing recovery (installed before the cloud-bots IPC). */
export function setBotWorkspaceRecoveryHooks(next: BotWorkspaceRecoveryHooks | null): void {
  recoveryHooks = next
}

/** Set once by the cloud-bots IPC; read by the cloud pairing recovery's hooks. */
export function setBotWorkspaceSessions(next: BotWorkspaceSessions | null): void {
  installed = next
}

export function botWorkspaceSessions(): BotWorkspaceSessions | null {
  return installed
}
