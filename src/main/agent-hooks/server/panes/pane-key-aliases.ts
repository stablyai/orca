import type { LegacyPaneKeyAliasEntry } from '#shared/orca-profiles/persisted-state-types'
import {
  canRegisterPaneKeyAlias,
  isOpaqueRemintedPaneKey
} from '#shared/workspace-layout/pane-key-alias'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { isValidPaneKey } from './pane-cache-keys'

export type PaneKeyAliasPersistenceListener = (entries: LegacyPaneKeyAliasEntry[]) => void

export type PaneKeyAliasEntry = {
  stablePaneKey: string
  ptyId: string | null
  updatedAt: number
  authorityVerified: boolean
}

export const PANE_KEY_ALIASES_MAX = 1024

/** Where a pane's status lives now, by each older key its processes may still post. */
export class PaneKeyAliases extends Map<string, PaneKeyAliasEntry> {
  private persistenceListener: PaneKeyAliasPersistenceListener | null = null

  setPersistenceListener(listener: PaneKeyAliasPersistenceListener | null): void {
    this.persistenceListener = listener
  }

  resolve(paneKey: string): string {
    return this.get(paneKey)?.stablePaneKey ?? paneKey
  }

  private persistable(): LegacyPaneKeyAliasEntry[] {
    return [...this].flatMap(([legacyPaneKey, { ptyId, stablePaneKey, updatedAt }]) =>
      ptyId ? [{ ptyId, legacyPaneKey, stablePaneKey, updatedAt }] : []
    )
  }

  notifyPersistence(): void {
    this.persistenceListener?.(this.persistable())
  }

  evictOldest(): void {
    while (this.size > PANE_KEY_ALIASES_MAX) {
      // Bound memory and cleanup work for untrusted renderer aliases.
      const oldestKey = this.keys().next().value
      if (!oldestKey) {
        break
      }
      this.delete(oldestKey)
    }
  }

  private physicalPaneKeyFor(paneKey: string, ptyId?: string): string {
    const ownerPaneKey = this.resolve(paneKey)
    let fallbackPaneKey = paneKey
    for (const [physicalPaneKey, entry] of this) {
      if (
        entry.stablePaneKey === ownerPaneKey &&
        (!ptyId || !entry.ptyId || entry.ptyId === ptyId)
      ) {
        if (entry.authorityVerified) {
          return physicalPaneKey
        }
        fallbackPaneKey = physicalPaneKey
      }
    }
    return fallbackPaneKey
  }

  canTransferFrom(
    fromPaneKey: string,
    ptyId: string | undefined,
    ownsPty: (physicalPaneKey: string, ptyId: string) => boolean
  ): boolean {
    if (!isValidPaneKey(fromPaneKey)) {
      return false
    }
    const ownerPaneKey = this.resolve(fromPaneKey)
    const physicalPaneKey = this.physicalPaneKeyFor(fromPaneKey, ptyId)
    const alias = this.get(physicalPaneKey)
    if (ptyId) {
      return Boolean(
        (alias?.authorityVerified && alias.ptyId === ptyId) ||
        ownsPty(physicalPaneKey, ptyId) ||
        (ownerPaneKey !== physicalPaneKey && ownsPty(ownerPaneKey, ptyId))
      )
    }
    // Status does not prove PTY ownership; ID-less moves require a verified alias.
    return alias?.authorityVerified === true
  }

  register(
    legacyPaneKey: string,
    stablePaneKey: string,
    ptyId?: string,
    updatedAt = Date.now(),
    options?: { overwriteExisting?: boolean; authorityVerified?: boolean }
  ): void {
    const fromPaneKey = legacyPaneKey.trim()
    const toPaneKey = stablePaneKey.trim()
    if (!canRegisterPaneKeyAlias(fromPaneKey, toPaneKey)) {
      return
    }
    const existing = this.get(fromPaneKey)
    if (existing && options?.overwriteExisting === false) {
      return
    }
    // Remint tokens lack tab identity; first ownership wins to prevent cross-tab reuse.
    if (existing && existing.stablePaneKey !== toPaneKey && isOpaqueRemintedPaneKey(fromPaneKey)) {
      return
    }
    const normalizedPtyId =
      typeof ptyId === 'string' && ptyId.trim().length > 0 ? ptyId.trim() : existing?.ptyId
    const normalizedUpdatedAt =
      Number.isFinite(updatedAt) && updatedAt > 0 ? updatedAt : (existing?.updatedAt ?? Date.now())
    const authorityVerified = options?.authorityVerified ?? false
    if (
      existing &&
      existing.stablePaneKey === toPaneKey &&
      existing.ptyId === (normalizedPtyId ?? null) &&
      existing.updatedAt === normalizedUpdatedAt &&
      existing.authorityVerified === authorityVerified
    ) {
      return
    }
    this.set(fromPaneKey, {
      stablePaneKey: toPaneKey,
      ptyId: normalizedPtyId ?? null,
      updatedAt: normalizedUpdatedAt,
      authorityVerified
    })
    this.evictOldest()
    if (normalizedPtyId) {
      this.notifyPersistence()
    }
  }

  withAliases(paneKey: string): Set<string> {
    const stable = this.resolve(paneKey)
    const aliases = [...this].filter(([, a]) => a.stablePaneKey === stable)
    return new Set([stable, paneKey, ...aliases.map(([aliasKey]) => aliasKey)])
  }

  normalizeHookBody(body: unknown): unknown {
    if (typeof body !== 'object' || body === null) {
      return body
    }
    const record = body as Record<string, unknown>
    const rawPaneKey = typeof record.paneKey === 'string' ? record.paneKey.trim() : ''
    const stablePaneKey = this.get(rawPaneKey)?.stablePaneKey
    if (!stablePaneKey) {
      return body
    }
    // Detached shells still post the physical key; route both pane and tab to the current owner.
    return { ...record, paneKey: stablePaneKey, tabId: parsePaneKey(stablePaneKey)?.tabId }
  }
}
