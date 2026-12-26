import type { Store } from '../../../persistence/loading-store/store'
import { hasRecordedLegacySharedCodexPane } from '../../../codex/configuration/homes/codex-pane-account-registry'
import { recoverInterruptedGuardedFileOperation } from '../../../filesystem/atomic-file-publication'
import { normalizeCodexRuntimeSelection } from '../../account-management/runtime-selection'
import { syncLegacySharedCodexConfigForRetainedPanes } from '../legacy-host/legacy-shared-config-compatibility'
import type { HostAccountSelection } from '../routing/host-account-selection'
import type { SharedCodexHomeLayout } from '../shared-codex-home-layout'
import type { SharedMirrorBaseline } from './shared-mirror-baseline'
import type { SharedRuntimeAuthFile } from './shared-runtime-auth-file'
import type { SharedRuntimeAuthProvenance } from './shared-runtime-auth-provenance'
import type { SystemDefaultAuthMirror } from './system-default-auth-mirror'

/** Keeps the retired shared mirror safe for the panes that still run in it. */
export class SharedMirrorUpkeep {
  constructor(
    private readonly deps: {
      store: Pick<Store, 'getSettings'>
      layout: Pick<SharedCodexHomeLayout, 'getRuntimeAuthPath'>
      runtimeAuth: Pick<SharedRuntimeAuthFile, 'lastWrittenAuthJson'>
      provenance: Pick<SharedRuntimeAuthProvenance, 'persist' | 'readRuntimeAuth' | 'resolveStatus'>
      systemAuthMirror: Pick<
        SystemDefaultAuthMirror,
        'captureSystemDefaultSnapshot' | 'refreshForRetainedPanes' | 'writeSystemDefaultAuth'
      >
      baseline: Pick<SharedMirrorBaseline, 'takeRefreshBlock'>
      selection: Pick<HostAccountSelection, 'isSystemDefaultRealHomeSelected'>
    }
  ) {}

  tryRecoverInterruptedAuthWrite(): void {
    try {
      recoverInterruptedGuardedFileOperation(this.deps.layout.getRuntimeAuthPath(), {
        credential: true
      })
    } catch (error) {
      console.warn('[codex-runtime-home] Failed to recover interrupted auth update:', error)
    }
  }

  reconcileForRetainedPanes(): void {
    if (
      !this.deps.selection.isSystemDefaultRealHomeSelected() ||
      !hasRecordedLegacySharedCodexPane()
    ) {
      return
    }
    this.refreshLoginForRetainedPanes()
    syncLegacySharedCodexConfigForRetainedPanes()
  }

  refreshLoginForRetainedPanes(): void {
    if (!this.deps.baseline.takeRefreshBlock()) {
      this.deps.systemAuthMirror.refreshForRetainedPanes()
    }
  }

  // A null system baseline allows one mirror-login import; recording the baseline ends eligibility.
  copyLoginIntoEmptySystemHome(): void {
    if (process.platform !== 'win32') {
      return
    }
    const { provenance, systemAuthMirror } = this.deps
    try {
      const status = provenance.resolveStatus()
      const runtimeAuth = provenance.readRuntimeAuth()
      if (
        status.kind !== 'committed' ||
        status.provenance.owner !== 'system-default' ||
        status.provenance.authJson !== null ||
        runtimeAuth === null
      ) {
        return
      }
      const copied = systemAuthMirror.writeSystemDefaultAuth(runtimeAuth, {
        expectedContents: null
      })
      // Record even declined copies so a later logout cannot resurrect this stale login (#5370).
      provenance.persist({ owner: 'system-default', authJson: runtimeAuth })
      if (copied) {
        systemAuthMirror.captureSystemDefaultSnapshot({ force: true })
      }
    } catch (error) {
      console.warn('[codex-runtime-home] Failed to copy the mirror login into ~/.codex:', error)
    }
  }

  forgetLastWrittenLogin(
    accountId = normalizeCodexRuntimeSelection(this.deps.store.getSettings()).host
  ): void {
    if (accountId === normalizeCodexRuntimeSelection(this.deps.store.getSettings()).host) {
      this.deps.runtimeAuth.lastWrittenAuthJson = null
    }
  }
}
