import { existsSync, readFileSync } from 'node:fs'
import { writeFileAtomically } from '../../../filesystem/atomic-file-publication'
import type {
  CodexSharedRuntimeAuthPendingProvenance,
  CodexSharedRuntimeAuthProvenance,
  CodexSharedRuntimeAuthProvenanceFile,
  CodexSharedRuntimeAuthProvenanceStatus
} from '../runtime-home-service-types'
import type { SharedCodexHomeLayout } from '../shared-codex-home-layout'

/** Records whose login the shared mirror's auth.json holds, surviving a crash between writes. */
export class SharedRuntimeAuthProvenance {
  constructor(
    private readonly layout: Pick<
      SharedCodexHomeLayout,
      'getRuntimeAuthPath' | 'getSharedRuntimeAuthProvenancePath'
    >
  ) {}

  persist(provenance: CodexSharedRuntimeAuthProvenanceFile): void {
    const provenancePath = this.layout.getSharedRuntimeAuthProvenancePath()
    const nextContents = `${JSON.stringify(provenance, null, 2)}\n`
    try {
      if (readFileSync(provenancePath).equals(Buffer.from(nextContents, 'utf-8'))) {
        return
      }
    } catch {
      // Missing or unreadable record: write as before.
    }
    writeFileAtomically(provenancePath, nextContents, { mode: 0o600 })
  }

  markManaged(accountId: string): void {
    const status = this.resolveStatus()
    if (
      status.kind === 'committed' &&
      status.provenance.owner === 'managed' &&
      status.provenance.accountId === accountId
    ) {
      return
    }
    const runtimeAuthJson = this.readRuntimeAuth()
    const systemDefaultBaseline = this.getUntouchedSystemDefaultBaseline(status, runtimeAuthJson)
    const provenance: CodexSharedRuntimeAuthProvenance = {
      owner: 'managed',
      accountId,
      ...(systemDefaultBaseline ? { systemDefaultBaseline } : {})
    }
    this.persist({
      owner: 'pending',
      next: provenance,
      runtimeAuthJson
    })
    if (this.readRuntimeAuth() === runtimeAuthJson) {
      this.persist(provenance)
    }
  }

  private getUntouchedSystemDefaultBaseline(
    status: CodexSharedRuntimeAuthProvenanceStatus,
    runtimeAuthJson: string | null
  ): { authJson: string | null } | null {
    if (status.kind !== 'committed') {
      return null
    }
    const baseline =
      status.provenance.owner === 'system-default'
        ? { authJson: status.provenance.authJson }
        : status.provenance.systemDefaultBaseline
    return baseline && runtimeAuthJson === baseline.authJson ? baseline : null
  }

  restoreUntouchedSystemDefault(
    provenance: Extract<CodexSharedRuntimeAuthProvenance, { owner: 'managed' }>
  ): Extract<CodexSharedRuntimeAuthProvenance, { owner: 'system-default' }> | null {
    const baseline = provenance.systemDefaultBaseline
    if (!baseline || this.readRuntimeAuth() !== baseline.authJson) {
      return null
    }
    const restored = { owner: 'system-default' as const, authJson: baseline.authJson }
    this.persist({
      owner: 'pending',
      next: restored,
      runtimeAuthJson: baseline.authJson
    })
    if (this.readRuntimeAuth() !== baseline.authJson) {
      return null
    }
    this.persist(restored)
    return restored
  }

  matches(
    status: CodexSharedRuntimeAuthProvenanceStatus,
    expected: CodexSharedRuntimeAuthProvenance
  ): boolean {
    if (status.kind !== 'committed' || status.provenance.owner !== expected.owner) {
      return false
    }
    return expected.owner === 'system-default'
      ? status.provenance.owner === 'system-default' &&
          status.provenance.authJson === expected.authJson
      : status.provenance.owner === 'managed' && status.provenance.accountId === expected.accountId
  }

  resolveStatus(): CodexSharedRuntimeAuthProvenanceStatus {
    const provenancePath = this.layout.getSharedRuntimeAuthProvenancePath()
    if (!existsSync(provenancePath)) {
      return { kind: 'missing' }
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(readFileSync(provenancePath, 'utf-8')) as unknown
    } catch {
      return { kind: 'fenced' }
    }
    const committed = this.parseSharedRuntimeAuthProvenance(parsed)
    if (committed) {
      return { kind: 'committed', provenance: committed }
    }
    const pending = this.parsePendingSharedRuntimeAuthProvenance(parsed)
    if (!pending || this.readRuntimeAuth() !== pending.runtimeAuthJson) {
      return { kind: 'fenced' }
    }
    try {
      this.persist(pending.next)
      return { kind: 'committed', provenance: pending.next }
    } catch {
      return { kind: 'fenced' }
    }
  }

  private parseSharedRuntimeAuthProvenance(
    value: unknown
  ): CodexSharedRuntimeAuthProvenance | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return null
    }
    const provenance = value as Record<string, unknown>
    if (
      provenance.owner === 'system-default' &&
      (typeof provenance.authJson === 'string' || provenance.authJson === null)
    ) {
      return { owner: 'system-default', authJson: provenance.authJson }
    }
    if (
      provenance.owner !== 'managed' ||
      typeof provenance.accountId !== 'string' ||
      provenance.accountId.length === 0
    ) {
      return null
    }
    const baseline = this.parseSystemDefaultBaseline(provenance.systemDefaultBaseline)
    if ('systemDefaultBaseline' in provenance && !baseline) {
      return null
    }
    return {
      owner: 'managed',
      accountId: provenance.accountId,
      ...(baseline ? { systemDefaultBaseline: baseline } : {})
    }
  }

  private parseSystemDefaultBaseline(value: unknown): { authJson: string | null } | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return null
    }
    const baseline = value as Record<string, unknown>
    return typeof baseline.authJson === 'string' || baseline.authJson === null
      ? { authJson: baseline.authJson }
      : null
  }

  private parsePendingSharedRuntimeAuthProvenance(
    value: unknown
  ): CodexSharedRuntimeAuthPendingProvenance | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return null
    }
    const pending = value as Record<string, unknown>
    const next = this.parseSharedRuntimeAuthProvenance(pending.next)
    return pending.owner === 'pending' &&
      next &&
      (typeof pending.runtimeAuthJson === 'string' || pending.runtimeAuthJson === null)
      ? { owner: 'pending', next, runtimeAuthJson: pending.runtimeAuthJson }
      : null
  }

  readRuntimeAuth(): string | null {
    try {
      return readFileSync(this.layout.getRuntimeAuthPath(), 'utf-8')
    } catch {
      return null
    }
  }
}
