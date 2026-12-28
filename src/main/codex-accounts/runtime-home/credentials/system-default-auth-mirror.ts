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
      let provenanceStatus = this.provenance.resolveStatus()
      if (
        provenanceStatus.kind === 'committed' &&
        provenanceStatus.provenance.owner === 'managed'
      ) {
        const restoredProvenance = this.provenance.restoreUntouchedSystemDefault(
          provenanceStatus.provenance
        )
        if (restoredProvenance) {
          provenanceStatus = { kind: 'committed', provenance: restoredProvenance }
        }
      }
      if (
        provenanceStatus.kind === 'fenced' ||
        (provenanceStatus.kind === 'committed' && provenanceStatus.provenance.owner === 'managed')
      ) {
        return
      }
      const systemAuth = this.runtimeAuth.readSystemDefaultAuth()
      if (!existsSync(runtimeAuthPath)) {
        const logoutMarkerStatus = this.runtimeAuth.getLogoutMarkerStatus()
        const snapshot = this.readSystemDefaultSnapshot(this.layout.getSystemDefaultSnapshotPath())
        const knownSystemAuthBaseline =
          provenanceStatus.kind === 'committed' &&
          provenanceStatus.provenance.owner === 'system-default'
            ? provenanceStatus.provenance.authJson
            : provenanceStatus.kind === 'missing'
              ? (this.runtimeAuth.lastWrittenAuthJson ?? snapshot?.authJson)
              : undefined
        if (systemAuth === null) {
          if (!this.runtimeAuth.systemDefaultAuthIsGone()) {
            return
          }
          if (
            provenanceStatus.kind === 'committed' &&
            provenanceStatus.provenance.owner === 'system-default' &&
            provenanceStatus.provenance.authJson === null &&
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
        if (
          logoutMarkerStatus.kind === 'system-default-changed' ||
          (knownSystemAuthBaseline !== undefined && knownSystemAuthBaseline !== systemAuth)
        ) {
          const replaced = this.runtimeAuth.write(
            systemAuth,
            { owner: 'system-default' },
            { expectedContents: null }
          )
          if (replaced) {
            this.captureSystemDefaultSnapshot({ force: true })
          }
        }
        return
      }
      const runtimeAuthBeforeSync = readFileSync(runtimeAuthPath, 'utf-8')
      const snapshot = this.readSystemDefaultSnapshot(this.layout.getSystemDefaultSnapshotPath())
      const provenance = provenanceStatus.kind === 'committed' ? provenanceStatus.provenance : null
      const knownSharedAuth =
        provenance?.owner === 'system-default'
          ? provenance.authJson
          : provenanceStatus.kind === 'missing'
            ? (this.runtimeAuth.lastWrittenAuthJson ?? snapshot?.authJson ?? null)
            : null
      // Only proven mirror bytes are safe to replace; other values may belong to retained panes.
      if (knownSharedAuth === null) {
        return
      }
      const sharedAuthOwnedBySystemDefault =
        runtimeAuthBeforeSync === knownSharedAuth ||
        (provenance?.owner === 'system-default' &&
          systemAuth === null &&
          codexAuthMatchesSystemDefaultIdentity(runtimeAuthBeforeSync, knownSharedAuth))
      if (
        !sharedAuthOwnedBySystemDefault ||
        (systemAuth === null && !this.runtimeAuth.systemDefaultAuthIsGone())
      ) {
        return
      }
      if (systemAuth === null) {
        removeFileAtomicallyIfUnchanged(runtimeAuthPath, runtimeAuthBeforeSync, {
          credential: true
        })
        if (existsSync(runtimeAuthPath)) {
          this.provenance.persist({ owner: 'fenced' })
          return
        }
        this.captureSystemDefaultSnapshot({ force: true })
        this.recordRuntimeLogout(null)
        return
      }
      if (runtimeAuthBeforeSync !== knownSharedAuth) {
        return
      }
      const replaced = this.runtimeAuth.write(
        systemAuth,
        { owner: 'system-default' },
        { expectedContents: runtimeAuthBeforeSync }
      )
      if (replaced) {
        this.captureSystemDefaultSnapshot({ force: true })
      }
    } catch (error) {
      console.warn('[codex-runtime-home] Failed to refresh retained-pane auth:', error)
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
