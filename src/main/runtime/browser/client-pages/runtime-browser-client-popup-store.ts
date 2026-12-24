import {
  MAX_CLIENT_HOSTED_POPUPS_PER_OPENER,
  type BrowserClientPopupStateSnapshot
} from '../../../../shared/browser/client-hosting/browser-client-popup-protocol'
import {
  sameRuntimeBrowserPlacement,
  type RuntimeBrowserClientPlacement
} from '../../../../shared/browser/client-hosting/runtime-browser-placement'
import {
  browserPopupPageId,
  browserPopupPageWebContentsId
} from '../../../browser/guest-lifecycle/popups/browser-popup-page-id'
import {
  freezeClientPopup,
  type ClosePopupOutcome,
  type LocalPopupConflictDetector,
  type RuntimeBrowserClientPage,
  type RuntimeBrowserClientPopup
} from './runtime-browser-client-page'
import {
  createRuntimeBrowserClientPopupAttachSync,
  remotePopupKey,
  type ActivePopupAttachSync,
  type RuntimeBrowserClientPopupAttachSync
} from './runtime-browser-client-popup-sync'

export type { ClosePopupOutcome, LocalPopupConflictDetector } from './runtime-browser-client-page'
export type { RuntimeBrowserClientPopupAttachSync } from './runtime-browser-client-popup-sync'

type UpsertPopupUpdate = {
  browserPageId: string
  url: string
  title: string
  loading: boolean
  revision: number
}

const DISAMBIGUATED_POPUP_ID_START = 1_000_000

/** Tracks ephemeral client-hosted popups separately from persistent client pages. */
export class RuntimeBrowserClientPopupStore {
  private readonly popups = new Map<string, RuntimeBrowserClientPopup>()
  private readonly byRemoteKey = new Map<string, string>()
  private readonly activeAttachSyncs = new Set<ActivePopupAttachSync>()
  private nextDisambiguatedId = DISAMBIGUATED_POPUP_ID_START

  constructor(
    private readonly pages: ReadonlyMap<string, RuntimeBrowserClientPage>,
    private readonly requireExactPage: (
      browserPageId: string,
      placement: RuntimeBrowserClientPlacement
    ) => RuntimeBrowserClientPage,
    private readonly getLocalPopupConflictDetector: () => LocalPopupConflictDetector | null = () =>
      null
  ) {}

  upsert(
    openerBrowserPageId: string,
    placement: RuntimeBrowserClientPlacement,
    update: UpsertPopupUpdate
  ): boolean {
    const opener = this.requireExactPage(openerBrowserPageId, placement)
    const accepted = this.upsertForOpener(opener, update)
    if (accepted) {
      this.recordLiveMutation(
        placement,
        opener.browserPageId,
        update.browserPageId,
        update.revision
      )
    }
    return accepted
  }

  close(
    remoteOrPublicPopupPageId: string,
    openerBrowserPageId: string,
    placement: RuntimeBrowserClientPlacement,
    revision?: number
  ): boolean {
    return this.closeWithOutcome(
      remoteOrPublicPopupPageId,
      openerBrowserPageId,
      placement,
      revision
    ).accepted
  }

  closeWithOutcome(
    remoteOrPublicPopupPageId: string,
    openerBrowserPageId: string,
    placement: RuntimeBrowserClientPlacement,
    revision?: number
  ): ClosePopupOutcome {
    const opener = this.requireExactPage(openerBrowserPageId, placement)
    if (revision !== undefined && (!Number.isSafeInteger(revision) || revision < 1)) {
      throw new Error('browser_page_metadata_revision_invalid')
    }
    const existing = this.resolvePopupForOpener(opener.browserPageId, remoteOrPublicPopupPageId)
    if (
      !existing ||
      existing.openerBrowserPageId !== opener.browserPageId ||
      !sameRuntimeBrowserPlacement(existing.placement, opener.placement)
    ) {
      if (revision !== undefined) {
        this.recordLiveMutation(
          placement,
          opener.browserPageId,
          remoteOrPublicPopupPageId,
          revision
        )
      }
      return { accepted: false, reason: 'absent' }
    }
    if (revision !== undefined && revision <= existing.metadataRevision) {
      return { accepted: false, reason: 'stale', storedRevision: existing.metadataRevision }
    }
    this.removePopup(existing)
    this.recordLiveMutation(
      placement,
      opener.browserPageId,
      existing.remotePopupPageId,
      revision ?? Number.MAX_SAFE_INTEGER
    )
    return { accepted: true }
  }

  delete(browserPageId: string): boolean {
    const existing = this.popups.get(browserPageId)
    if (!existing) {
      return false
    }
    this.removePopup(existing)
    return true
  }

  retireForOpener(openerBrowserPageId: string, placement?: RuntimeBrowserClientPlacement): number {
    if (placement) {
      const current = this.pages.get(openerBrowserPageId)
      if (!current || !sameRuntimeBrowserPlacement(current.placement, placement)) {
        return 0
      }
    }
    for (const sync of this.activeAttachSyncs) {
      sync.retiredOpeners.add(openerBrowserPageId)
    }
    let removed = 0
    for (const popup of this.popups.values()) {
      if (popup.openerBrowserPageId === openerBrowserPageId) {
        this.removePopup(popup)
        removed += 1
      }
    }
    return removed
  }

  beginAttachSync(
    browserHostClientId: string,
    browserHostGeneration: number
  ): RuntimeBrowserClientPopupAttachSync {
    return createRuntimeBrowserClientPopupAttachSync(
      {
        pages: this.pages,
        popups: this.popups,
        activeAttachSyncs: this.activeAttachSyncs,
        removePopup: (popup) => this.removePopup(popup),
        upsertForOpener: (opener, update) => this.upsertForOpener(opener, update)
      },
      browserHostClientId,
      browserHostGeneration
    )
  }

  syncForLease(
    browserHostClientId: string,
    browserHostGeneration: number,
    snapshots: readonly BrowserClientPopupStateSnapshot[]
  ): void {
    this.beginAttachSync(browserHostClientId, browserHostGeneration).finish(snapshots)
  }

  get(browserPageId: string): RuntimeBrowserClientPopup | undefined {
    return this.popups.get(browserPageId)
  }

  getOpener(browserPageId: string): RuntimeBrowserClientPage | undefined {
    const popup = this.popups.get(browserPageId)
    return popup ? this.pages.get(popup.openerBrowserPageId) : undefined
  }

  forPages(
    pages: readonly Pick<RuntimeBrowserClientPage, 'browserPageId'>[]
  ): readonly RuntimeBrowserClientPopup[] {
    if (this.popups.size === 0 || pages.length === 0) {
      return []
    }
    const openerIds = new Set(pages.map((page) => page.browserPageId))
    const result: RuntimeBrowserClientPopup[] = []
    for (const popup of this.popups.values()) {
      if (openerIds.has(popup.openerBrowserPageId)) {
        result.push(popup)
      }
    }
    return result
  }

  private resolvePopupForOpener(
    openerBrowserPageId: string,
    remoteOrPublicId: string
  ): RuntimeBrowserClientPopup | undefined {
    const mapped = this.byRemoteKey.get(remotePopupKey(openerBrowserPageId, remoteOrPublicId))
    if (mapped) {
      return this.popups.get(mapped)
    }
    const direct = this.popups.get(remoteOrPublicId)
    return direct?.openerBrowserPageId === openerBrowserPageId ? direct : undefined
  }

  private removePopup(popup: RuntimeBrowserClientPopup): void {
    this.popups.delete(popup.browserPageId)
    const key = remotePopupKey(popup.openerBrowserPageId, popup.remotePopupPageId)
    if (this.byRemoteKey.get(key) === popup.browserPageId) {
      this.byRemoteKey.delete(key)
    }
  }

  private isPublicPopupIdTaken(candidate: string): boolean {
    const localDetector = this.getLocalPopupConflictDetector()
    return (
      this.popups.has(candidate) ||
      this.pages.has(candidate) ||
      Boolean(localDetector?.hasLocalPopupId(candidate))
    )
  }

  private allocatePublicPopupId(remotePopupPageId: string): string {
    const hasLocalEngine = Boolean(this.getLocalPopupConflictDetector()?.hasLocalEngine?.())
    if (!hasLocalEngine && !this.isPublicPopupIdTaken(remotePopupPageId)) {
      return remotePopupPageId
    }
    while (true) {
      const candidate = browserPopupPageId(this.nextDisambiguatedId++)
      if (!this.isPublicPopupIdTaken(candidate)) {
        return candidate
      }
    }
  }

  private upsertForOpener(opener: RuntimeBrowserClientPage, update: UpsertPopupUpdate): boolean {
    if (browserPopupPageWebContentsId(update.browserPageId) === null) {
      throw new Error('browser_runtime_page_identity_invalid')
    }
    if (!Number.isSafeInteger(update.revision) || update.revision < 1) {
      throw new Error('browser_page_metadata_revision_invalid')
    }
    if (this.pages.has(update.browserPageId)) {
      return false
    }
    const key = remotePopupKey(opener.browserPageId, update.browserPageId)
    const existingId = this.byRemoteKey.get(key)
    const existing = existingId ? this.popups.get(existingId) : undefined
    if (existing) {
      if (
        sameRuntimeBrowserPlacement(existing.placement, opener.placement) &&
        update.revision <= existing.metadataRevision
      ) {
        return false
      }
    } else if (this.countForOpener(opener.browserPageId) >= MAX_CLIENT_HOSTED_POPUPS_PER_OPENER) {
      return false
    }
    const publicId = existing?.browserPageId ?? this.allocatePublicPopupId(update.browserPageId)
    this.popups.set(publicId, freezeClientPopup(opener, publicId, update))
    this.byRemoteKey.set(key, publicId)
    return true
  }

  private recordLiveMutation(
    placement: RuntimeBrowserClientPlacement,
    openerBrowserPageId: string,
    remotePopupPageId: string,
    revision: number
  ): void {
    if (this.activeAttachSyncs.size === 0) {
      return
    }
    const key = remotePopupKey(openerBrowserPageId, remotePopupPageId)
    for (const sync of this.activeAttachSyncs) {
      if (
        sync.browserHostClientId === placement.browserHostClientId &&
        sync.browserHostGeneration === placement.browserHostGeneration
      ) {
        const previous = sync.liveMutations.get(key) ?? 0
        if (revision > previous) {
          sync.liveMutations.set(key, revision)
        }
      }
    }
  }

  private countForOpener(openerBrowserPageId: string): number {
    let count = 0
    for (const popup of this.popups.values()) {
      if (popup.openerBrowserPageId === openerBrowserPageId) {
        count += 1
      }
    }
    return count
  }
}
