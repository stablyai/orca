// The bot workspaces this computer opened after a takeover, and what a dropped connection to one
// means (WS-5): a revoke drops the session without any push, so before reconnecting, ask the
// connector for access. `no_takeover` means the takeover ended: close the session and say so.
// Access granted means a real drop: wake, re-pair and reconnect through the pairing recovery.
import type { CloudBotsResult } from '../../shared/cloud-bots-ipc/cloud-bots-ipc-contract'
import type { BotWorkspaceTarget } from './bot-workspace-open'
import type { BotWorkspaceStore } from './bot-workspace-store'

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
  now?: () => number
}

/** What the cloud pairing recovery lends: it owns the saved servers and their re-pairing. */
export type BotWorkspaceRecoveryHooks = {
  /** The sandbox behind a saved server, or null when it isn't a cloud workspace. */
  sandboxIdFor: (environmentId: string) => string | null
  /** Re-pairs the server through the cloud pairing recovery (which calls `grantFor`). */
  recover: (environmentId: string) => Promise<unknown>
  /** Drops the server's live transport so nothing keeps retrying the revoked pairing. */
  closeSession: (environmentId: string) => void | Promise<void>
  /** Tells the window: "Your takeover ended". */
  notifyEnded: (environmentId: string, target: BotWorkspaceTarget) => void
}

export function createBotWorkspaceSessions(deps: BotWorkspaceSessionsDeps) {
  const now = deps.now ?? Date.now
  const targets = new Map<string, BotWorkspaceTarget>()
  // Read once at startup, well before any reconnect; entries remembered since then win.
  const loaded = deps.store
    .load()
    .then((saved) => {
      for (const [sandboxId, target] of saved) {
        if (!targets.has(sandboxId)) {
          targets.set(sandboxId, target)
        }
      }
    })
    .catch(() => undefined)
  const checkedAt = new Map<string, number>()
  const checking = new Map<string, Promise<void>>()

  const targetFor = (environmentId: string): BotWorkspaceTarget | null => {
    const sandboxId = recoveryHooks?.sandboxIdFor(environmentId)
    return sandboxId ? (targets.get(sandboxId) ?? null) : null
  }

  const ended = async (environmentId: string, target: BotWorkspaceTarget): Promise<void> => {
    for (const [sandboxId, entry] of targets) {
      if (entry.workspaceId === target.workspaceId) {
        targets.delete(sandboxId)
        void deps.store.set(sandboxId, null).catch(() => undefined)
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

  return {
    /** A takeover's workspace was opened on this computer. */
    remember(sandboxId: string, target: BotWorkspaceTarget): Promise<void> {
      targets.set(sandboxId, target)
      return deps.store.set(sandboxId, target).catch(() => undefined)
    },

    /** Resolves once the workspaces remembered before this start are known. */
    ready(): Promise<void> {
      return loaded
    },

    isBotSandbox(sandboxId: string): boolean {
      return targets.has(sandboxId)
    },

    /**
     * The pairing recovery's grant for a bot sandbox: wake and grant with assertions. A finished
     * takeover answers 403, which the recovery reads as access lost. Null for any other sandbox.
     */
    async grantFor(sandboxId: string): Promise<Grant | GrantRefusal | null> {
      await loaded
      const target = targets.get(sandboxId)
      return target ? deps.openGrant(target) : null
    },

    /** Any call or subscription to a server failed. Bot workspaces check access before reconnecting. */
    noteFailure(environmentId: string): Promise<void> | null {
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
    },

    /** The recovery found access lost for this sandbox: the takeover is over. */
    async accessLost(environmentId: string, sandboxId: string): Promise<boolean> {
      await loaded
      const target = targets.get(sandboxId)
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
