import { existsSync, chmodSync, readFileSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { getSystemCodexHomePath } from '../../../codex/configuration/homes/codex-home-paths'
import {
  writeFileAtomically,
  writeFileAtomicallyIfUnchanged
} from '../../../filesystem/atomic-file-publication'
import type {
  CodexRuntimeLogoutMarker,
  CodexRuntimeLogoutMarkerStatus,
  CodexSharedRuntimeAuthProvenance
} from '../runtime-home-service-types'
import type { SharedCodexHomeLayout } from '../shared-codex-home-layout'
import type { SharedRuntimeAuthProvenance } from './shared-runtime-auth-provenance'

/** The shared mirror's auth.json and the marker that records a logout from it. */
export class SharedRuntimeAuthFile {
  // Differences from this baseline indicate an external login or Codex token refresh.
  lastWrittenAuthJson: string | null = null

  constructor(
    private readonly layout: Pick<
      SharedCodexHomeLayout,
      'getRuntimeAuthPath' | 'getRuntimeLogoutMarkerPath'
    >,
    private readonly provenance: Pick<
      SharedRuntimeAuthProvenance,
      'matches' | 'persist' | 'resolveStatus'
    >
  ) {}

  /** True only when ~/.codex/auth.json, or its link's target, is surely gone: unreadable is no logout. */
  systemDefaultAuthIsGone(): boolean {
    try {
      statSync(join(getSystemCodexHomePath(), 'auth.json'))
      return false
    } catch (error) {
      return isDefinitiveAbsence(error)
    }
  }

  readSystemDefaultAuth(): string | null {
    const systemDefaultAuthPath = join(getSystemCodexHomePath(), 'auth.json')
    return existsSync(systemDefaultAuthPath) ? readFileSync(systemDefaultAuthPath, 'utf-8') : null
  }

  write(
    contents: string,
    owner: { owner: 'system-default' } | { owner: 'managed'; accountId: string },
    options?: { expectedContents: string | null }
  ): boolean {
    const runtimeAuthPath = this.layout.getRuntimeAuthPath()
    if (options && !this.fileContentsMatchExpected(runtimeAuthPath, options.expectedContents)) {
      return false
    }
    const provenance: CodexSharedRuntimeAuthProvenance =
      owner.owner === 'system-default' ? { owner: 'system-default', authJson: contents } : owner
    const runtimeAuthComparison = this.compareFileContents(runtimeAuthPath, contents)
    if (runtimeAuthComparison === null) {
      // An unreadable file may hold newly rotated tokens; refuse rather than overwrite them.
      return false
    }
    const runtimeAuthAlreadyMatches = runtimeAuthComparison
    if (
      runtimeAuthAlreadyMatches &&
      this.provenance.matches(this.provenance.resolveStatus(), provenance)
    ) {
      this.ensureOwnerOnlyMode(runtimeAuthPath)
      this.lastWrittenAuthJson = contents
      this.clearLogoutMarker()
      return true
    }
    this.provenance.persist({
      owner: 'pending',
      next: provenance,
      runtimeAuthJson: contents
    })
    if (runtimeAuthAlreadyMatches) {
      this.ensureOwnerOnlyMode(runtimeAuthPath)
      this.lastWrittenAuthJson = contents
      this.provenance.persist(provenance)
      this.clearLogoutMarker()
      return true
    }
    const replaced = options
      ? writeFileAtomicallyIfUnchanged(runtimeAuthPath, options.expectedContents, contents, {
          mode: 0o600,
          credential: true
        })
      : (writeFileAtomically(runtimeAuthPath, contents, { mode: 0o600 }), true)
    if (!replaced) {
      return false
    }
    this.lastWrittenAuthJson = contents
    this.provenance.persist(provenance)
    this.clearLogoutMarker()
    return true
  }

  /** Missing files compare false; null means an inconclusive read that cannot authorize a write. */
  private compareFileContents(targetPath: string, contents: string): boolean | null {
    try {
      return readFileSync(targetPath, 'utf-8') === contents
    } catch (error) {
      return isDefinitiveAbsence(error) ? false : null
    }
  }

  private fileContentsEqual(targetPath: string, contents: string): boolean {
    return this.compareFileContents(targetPath, contents) === true
  }

  private fileContentsMatchExpected(targetPath: string, expectedContents: string | null): boolean {
    if (expectedContents === null) {
      // This precheck can misread locks as absence; atomic publication still refuses to overwrite.
      return !existsSync(targetPath)
    }
    return this.fileContentsEqual(targetPath, expectedContents)
  }

  ensureOwnerOnlyMode(targetPath: string): void {
    if (process.platform === 'win32') {
      return
    }
    try {
      chmodSync(targetPath, 0o600)
    } catch {
      /* Best effort: the next atomic write will set the restrictive mode. */
    }
  }

  getLogoutMarkerStatus(): CodexRuntimeLogoutMarkerStatus {
    const marker = this.readLogoutMarker()
    if (!marker) {
      return { kind: 'missing' }
    }
    const systemDefaultAuthJson = this.readSystemDefaultAuth()
    if (systemDefaultAuthJson === marker.systemDefaultAuthJson) {
      return { kind: 'applies' }
    }
    this.clearLogoutMarker()
    return { kind: 'system-default-changed', systemDefaultAuthJson }
  }

  persistLogoutMarker(systemDefaultAuthJson = this.readSystemDefaultAuth()): void {
    const marker: CodexRuntimeLogoutMarker = {
      systemDefaultAuthJson,
      loggedOutAt: Date.now()
    }
    writeFileAtomically(
      this.layout.getRuntimeLogoutMarkerPath(),
      `${JSON.stringify(marker, null, 2)}\n`,
      {
        mode: 0o600
      }
    )
  }

  private readLogoutMarker(): CodexRuntimeLogoutMarker | null {
    let parsed: unknown
    try {
      parsed = JSON.parse(readFileSync(this.layout.getRuntimeLogoutMarkerPath(), 'utf-8'))
    } catch {
      return null
    }
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      Array.isArray(parsed) ||
      !('systemDefaultAuthJson' in parsed) ||
      !('loggedOutAt' in parsed)
    ) {
      return null
    }
    const marker = parsed as { systemDefaultAuthJson: unknown; loggedOutAt: unknown }
    if (
      (marker.systemDefaultAuthJson !== null && typeof marker.systemDefaultAuthJson !== 'string') ||
      typeof marker.loggedOutAt !== 'number'
    ) {
      return null
    }
    return marker as CodexRuntimeLogoutMarker
  }

  clearLogoutMarker(): void {
    rmSync(this.layout.getRuntimeLogoutMarkerPath(), { force: true })
  }
}
