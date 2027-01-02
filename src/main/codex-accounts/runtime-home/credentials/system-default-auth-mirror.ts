import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { getSystemCodexHomePath } from '../../../codex/configuration/homes/codex-home-paths'
import {
  removeFileAtomicallyIfUnchanged,
  writeFileAtomically,
  writeFileAtomicallyIfUnchanged
} from '../../../filesystem/atomic-file-publication'
import { codexAuthMatchesSystemDefaultIdentity } from '../../credentials/codex-auth-identity'
import type { CodexSystemDefaultSnapshot } from '../runtime-home-service-types'
import type { SharedCodexHomeLayout } from '../shared-codex-home-layout'
import type { SharedRuntimeAuthFile } from './shared-runtime-auth-file'
import type { SharedRuntimeAuthProvenance } from './shared-runtime-auth-provenance'
import { resolveSystemDefaultMirrorClaim } from './system-default-mirror-claim'
import { parseSystemDefaultSnapshot } from './system-default-snapshot'

type SystemDefaultMirrorStatus =
  | { kind: 'missing' }
  | { kind: 'committed'; authJson: string | null }

/** Keeps the shared mirror's login and its snapshot in step with ~/.codex, both ways. */
export class SystemDefaultAuthMirror {
  constructor(
    private readonly layout: Pick<
      SharedCodexHomeLayout,
      'getRuntimeAuthPath' | 'getSystemDefaultSnapshotPath'
    >,
    private readonly provenance: Pick<
      SharedRuntimeAuthProvenance,
      'persist' | 'resolveStatus' | 'restoreUntouchedSystemDefault'
    >,
    private readonly runtimeAuth: SharedRuntimeAuthFile
  ) {}

  captureSystemDefaultSnapshot(options: { force: boolean }): void {
    const snapshotPath = this.layout.getSystemDefaultSnapshotPath()
    if (!options.force && existsSync(snapshotPath)) {
      return
    }

    const snapshot: CodexSystemDefaultSnapshot = {
      authJson: this.runtimeAuth.readSystemDefaultAuth()
    }
    writeFileAtomically(snapshotPath, `${JSON.stringify(snapshot, null, 2)}\n`, { mode: 0o600 })
  }

  private readSystemDefaultSnapshot(snapshotPath: string): CodexSystemDefaultSnapshot | null {
    try {
      return parseSystemDefaultSnapshot(readFileSync(snapshotPath, 'utf-8'))
    } catch {
      return null
    }
  }

  clearSystemDefaultSnapshot(): void {
    rmSync(this.layout.getSystemDefaultSnapshotPath(), { force: true })
  }

  syncWithSystemDefault(): void {
    const runtimeAuthPath = this.layout.getRuntimeAuthPath()
    const systemDefaultAuthPath = join(getSystemCodexHomePath(), 'auth.json')
    if (!existsSync(runtimeAuthPath)) {
      return
    }

    try {
      const runtimeAuth = readFileSync(runtimeAuthPath, 'utf-8')
      const provenanceStatus = this.provenance.resolveStatus()
      const provenance = provenanceStatus.kind === 'committed' ? provenanceStatus.provenance : null
      if (provenance?.owner === 'managed') {
        if (existsSync(systemDefaultAuthPath)) {
          this.captureSystemDefaultSnapshot({ force: true })
          const systemDefaultAuth = readFileSync(systemDefaultAuthPath, 'utf-8')
          this.runtimeAuth.write(systemDefaultAuth, { owner: 'system-default' })
          return
        }
        const loggedOut = this.runtimeAuth.systemDefaultAuthIsGone()
        if (loggedOut) {
          this.captureSystemDefaultSnapshot({ force: true })
        }
        this.clearRuntimeAuthAfterSystemDefaultLogout(runtimeAuthPath, loggedOut)
        return
      }
      const snapshot = this.readSystemDefaultSnapshot(this.layout.getSystemDefaultSnapshotPath())
      const { ownershipProven, mirroredAuthJson } = resolveSystemDefaultMirrorClaim(
        runtimeAuth,
        provenanceStatus,
        this.runtimeAuth.lastWrittenAuthJson,
        snapshot?.authJson ?? null
      )
      if (!existsSync(systemDefaultAuthPath)) {
        // An unreadable auth.json is no logout: the runtime copy may hold the only refreshed token.
        if (!this.runtimeAuth.systemDefaultAuthIsGone()) {
          return
        }
        if (mirroredAuthJson !== null && runtimeAuth === mirroredAuthJson) {
          this.clearRuntimeAuthAfterSystemDefaultLogout(runtimeAuthPath)
          return
        }
        if (
          ownershipProven &&
          mirroredAuthJson !== null &&
          codexAuthMatchesSystemDefaultIdentity(runtimeAuth, mirroredAuthJson)
        ) {
          this.clearRuntimeAuthAfterSystemDefaultLogout(runtimeAuthPath)
        }
        return
      }
      const systemDefaultAuth = readFileSync(systemDefaultAuthPath, 'utf-8')
      if (runtimeAuth === systemDefaultAuth) {
        this.runtimeAuth.write(systemDefaultAuth, { owner: 'system-default' })
        return
      }
      if (
        ownershipProven &&
        mirroredAuthJson !== null &&
        systemDefaultAuth === mirroredAuthJson &&
        codexAuthMatchesSystemDefaultIdentity(runtimeAuth, mirroredAuthJson)
      ) {
        // Read back runtime refreshes so the next sync cannot overwrite them with stale system tokens.
        this.writeSystemDefaultAuth(runtimeAuth)
        this.captureSystemDefaultSnapshot({ force: true })
        this.runtimeAuth.write(runtimeAuth, { owner: 'system-default' })
        return
      }
      this.captureSystemDefaultSnapshot({ force: true })
      this.runtimeAuth.write(systemDefaultAuth, { owner: 'system-default' })
    } catch (error) {
      console.warn('[codex-runtime-home] Failed to sync system-default auth:', error)
    }
  }

  refreshForRetainedPanes(): void {
    const runtimeAuthPath = this.layout.getRuntimeAuthPath()
    try {
      const status = this.resolveStatusForRetainedPanes()
      if (!status) {
        return
      }
      const systemAuth = this.runtimeAuth.readSystemDefaultAuth()
      if (existsSync(runtimeAuthPath)) {
        this.refreshRuntimeAuth(runtimeAuthPath, status, systemAuth)
      } else {
        this.refreshMissingRuntimeAuth(status, systemAuth)
      }
    } catch (error) {
      console.warn('[codex-runtime-home] Failed to refresh retained-pane auth:', error)
    }
  }

  /** Null when the mirror is a managed account's, or nobody can tell whose it is. */
  private resolveStatusForRetainedPanes(): SystemDefaultMirrorStatus | null {
    const status = this.provenance.resolveStatus()
    if (status.kind !== 'committed') {
      return status.kind === 'missing' ? { kind: 'missing' } : null
    }
    const provenance =
      status.provenance.owner === 'managed'
        ? this.provenance.restoreUntouchedSystemDefault(status.provenance)
        : status.provenance
    return provenance && { kind: 'committed', authJson: provenance.authJson }
  }

  /** The login the mirror last held; undefined when nothing recorded one. */
  private lastKnownMirrorAuth(
    status: SystemDefaultMirrorStatus,
    snapshot: CodexSystemDefaultSnapshot | null
  ): string | null | undefined {
    return status.kind === 'committed'
      ? status.authJson
      : (this.runtimeAuth.lastWrittenAuthJson ?? snapshot?.authJson)
  }

  private refreshMissingRuntimeAuth(
    status: SystemDefaultMirrorStatus,
    systemAuth: string | null
  ): void {
    const logoutMarkerStatus = this.runtimeAuth.getLogoutMarkerStatus()
    const snapshot = this.readSystemDefaultSnapshot(this.layout.getSystemDefaultSnapshotPath())
    if (systemAuth === null) {
      if (!this.runtimeAuth.systemDefaultAuthIsGone()) {
        return
      }
      if (
        status.kind === 'committed' &&
        status.authJson === null &&
        logoutMarkerStatus.kind === 'applies' &&
        snapshot?.authJson === null
      ) {
        this.runtimeAuth.lastWrittenAuthJson = null
        return
      }
      // Commit a crashed logout before a managed transition discards its recovery baseline.
      this.captureSystemDefaultSnapshot({ force: true })
      this.recordRuntimeLogout(null)
      return
    }
    const knownAuth = this.lastKnownMirrorAuth(status, snapshot)
    if (
      logoutMarkerStatus.kind === 'system-default-changed' ||
      (knownAuth !== undefined && knownAuth !== systemAuth)
    ) {
      this.replaceRuntimeAuth(systemAuth, null)
    }
  }

  private refreshRuntimeAuth(
    runtimeAuthPath: string,
    status: SystemDefaultMirrorStatus,
    systemAuth: string | null
  ): void {
    const runtimeAuth = readFileSync(runtimeAuthPath, 'utf-8')
    const snapshot = this.readSystemDefaultSnapshot(this.layout.getSystemDefaultSnapshotPath())
    const knownAuth = this.lastKnownMirrorAuth(status, snapshot) ?? null
    // Only proven mirror bytes are safe to replace; other values may belong to retained panes.
    if (knownAuth === null) {
      return
    }
    if (systemAuth !== null) {
      if (runtimeAuth === knownAuth) {
        this.replaceRuntimeAuth(systemAuth, runtimeAuth)
      }
      return
    }
    const ownedBySystemDefault =
      runtimeAuth === knownAuth ||
      (status.kind === 'committed' && codexAuthMatchesSystemDefaultIdentity(runtimeAuth, knownAuth))
    if (!ownedBySystemDefault || !this.runtimeAuth.systemDefaultAuthIsGone()) {
      return
    }
    removeFileAtomicallyIfUnchanged(runtimeAuthPath, runtimeAuth, { credential: true })
    if (existsSync(runtimeAuthPath)) {
      this.provenance.persist({ owner: 'fenced' })
      return
    }
    this.captureSystemDefaultSnapshot({ force: true })
    this.recordRuntimeLogout(null)
  }

  private replaceRuntimeAuth(systemAuth: string, expectedContents: string | null): void {
    if (this.runtimeAuth.write(systemAuth, { owner: 'system-default' }, { expectedContents })) {
      this.captureSystemDefaultSnapshot({ force: true })
    }
  }

  restoreSystemDefaultSnapshot(options: { detectExternalLogin: boolean }): void {
    const snapshotPath = this.layout.getSystemDefaultSnapshotPath()
    const runtimeAuthPath = this.layout.getRuntimeAuthPath()
    const systemDefaultAuthPath = join(getSystemCodexHomePath(), 'auth.json')
    if (existsSync(systemDefaultAuthPath)) {
      const systemDefaultAuth = readFileSync(systemDefaultAuthPath, 'utf-8')
      this.captureSystemDefaultSnapshot({ force: true })
      this.runtimeAuth.write(systemDefaultAuth, { owner: 'system-default' })
      return
    }

    if (options.detectExternalLogin && !existsSync(runtimeAuthPath)) {
      // A missing runtime credential records a local logout and must not revive snapshot auth.
      this.recordRuntimeLogout()
      return
    }

    if (options.detectExternalLogin) {
      // Preserve system logout when switching back from a managed account.
      rmSync(runtimeAuthPath, { force: true })
      this.captureSystemDefaultSnapshot({ force: true })
      this.recordRuntimeLogout()
      return
    }

    if (!existsSync(snapshotPath)) {
      this.captureSystemDefaultSnapshot({ force: true })
    }

    let snapshot = this.readSystemDefaultSnapshot(snapshotPath)
    if (!snapshot) {
      console.warn('[codex-runtime-home] Ignoring invalid system-default auth snapshot')
      rmSync(snapshotPath, { force: true })
      this.captureSystemDefaultSnapshot({ force: true })
      snapshot = this.readSystemDefaultSnapshot(snapshotPath)
    }
    if (!snapshot || snapshot.authJson === null) {
      rmSync(runtimeAuthPath, { force: true })
      this.runtimeAuth.lastWrittenAuthJson = null
      this.provenance.persist({ owner: 'system-default', authJson: null })
      return
    }
    this.runtimeAuth.write(snapshot.authJson, { owner: 'system-default' })
  }

  writeSystemDefaultAuth(contents: string, options?: { expectedContents: string | null }): boolean {
    const systemDefaultAuthPath = join(getSystemCodexHomePath(), 'auth.json')
    mkdirSync(dirname(systemDefaultAuthPath), { recursive: true })
    if (!options) {
      writeFileAtomically(systemDefaultAuthPath, contents, { mode: 0o600 })
    } else if (
      !writeFileAtomicallyIfUnchanged(systemDefaultAuthPath, options.expectedContents, contents, {
        mode: 0o600,
        credential: true
      })
    ) {
      return false
    }
    this.runtimeAuth.ensureOwnerOnlyMode(systemDefaultAuthPath)
    return true
  }

  private clearRuntimeAuthAfterSystemDefaultLogout(path: string, snapshot = true): void {
    rmSync(path, { force: true })
    if (snapshot) {
      this.captureSystemDefaultSnapshot({ force: true })
    }
    this.recordRuntimeLogout()
  }

  private recordRuntimeLogout(systemDefaultAuthJson?: null): void {
    this.runtimeAuth.persistLogoutMarker(systemDefaultAuthJson)
    this.runtimeAuth.lastWrittenAuthJson = null
    this.provenance.persist({ owner: 'system-default', authJson: null })
  }
}
