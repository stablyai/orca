import type { SharedRuntimeAuthFile } from './shared-runtime-auth-file'
import type { SharedRuntimeAuthProvenance } from './shared-runtime-auth-provenance'

/** Whose login the shared mirror was last synced for, so a switch never adopts stale credentials. */
export class SharedMirrorBaseline {
  // Null means System default.
  private accountId: string | null = null
  private selfContainedHomeInUse = false
  private refreshBlockedByManagedTransition = false

  constructor(
    private readonly runtimeAuth: Pick<SharedRuntimeAuthFile, 'lastWrittenAuthJson'>,
    private readonly provenance: Pick<SharedRuntimeAuthProvenance, 'markManaged'>
  ) {}

  get isSystemDefault(): boolean {
    return this.accountId === null
  }

  get isSelfContainedHomeInUse(): boolean {
    return this.selfContainedHomeInUse
  }

  startFrom(accountId: string | null): void {
    this.accountId = accountId
  }

  /** The account keeps its login in its own home; the mirror is left as it was. */
  adoptSelfContainedAccount(accountId: string): void {
    this.accountId = accountId
    this.selfContainedHomeInUse = true
    this.refreshBlockedByManagedTransition = true
    this.provenance.markManaged(accountId)
  }

  releaseSelfContainedAccount(): void {
    this.accountId = null
    this.selfContainedHomeInUse = false
  }

  /** Drops the baseline without reading mirror bytes a self-contained account left stale. */
  leaveSelfContainedHome(): void {
    this.selfContainedHomeInUse = false
    this.discard()
  }

  /** The retained-pane refresh waits until durable provenance can establish ownership. */
  leaveManagedMirror(): void {
    this.refreshBlockedByManagedTransition = true
    this.discard()
  }

  discard(): void {
    this.accountId = null
    this.runtimeAuth.lastWrittenAuthJson = null
  }

  /** True when a managed transition blocks this refresh; the next one is then allowed. */
  takeRefreshBlock(): boolean {
    if (this.refreshBlockedByManagedTransition || this.accountId !== null) {
      this.refreshBlockedByManagedTransition = false
      return true
    }
    return false
  }
}
