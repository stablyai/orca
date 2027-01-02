import type { CrewParentClaim, CrewParentResource } from './crew-parent-inputs'
import type { CrewAssignmentRow } from './crew-query'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { paneKeyMatchSuffix } from '../db/pane-key-match'

type ProvenanceRow = Pick<CrewParentClaim, 'id' | 'handle' | 'pane' | 'session' | 'process'>
type ParentRows = {
  claims: CrewParentClaim[]
  creators: CrewParentClaim[]
  creatorAssignments: CrewAssignmentRow[]
  resources: CrewParentResource[]
}
type Provenance = { local: ProvenanceRow[]; remote: ProvenanceRow[] }

/** Dispatches that claim an address or pane, with their creators and terminals. Each key is read once. */
export class CrewSourceClaims {
  private readonly claims = new Map<string, CrewParentClaim>()
  private readonly claimsByKey = new Map<string, Set<string>>()
  private readonly creators = new Map<string, CrewParentClaim>()
  private readonly creatorAssignments = new Map<string, CrewAssignmentRow>()
  private readonly resources = new Map<string, CrewParentResource>()
  private readonly resourcesByKey = new Map<string, Set<string>>()
  private readonly covered = new Set<string>()

  constructor(
    private readonly sourceFingerprint: string | null,
    private readonly read: (addresses: string[], panes: string[]) => ParentRows | null
  ) {}

  parentInputs(addresses: string[], panes: string[] = []) {
    this.load(addresses, panes)
    const keys = [...addresses, ...panes.map(paneIndexKey)]
    const ids = new Set(keys.flatMap((key) => [...(this.claimsByKey.get(key) ?? [])]))
    const selected = [...ids].map((id) => this.claims.get(id)!)
    const resourceIds = new Set(
      [...keys, ...selected.map((row) => `dispatch:${row.id}`)].flatMap((key) => [
        ...(this.resourcesByKey.get(key) ?? [])
      ])
    )
    return {
      claims: selected,
      sourceFingerprint: this.sourceFingerprint,
      creatorAssignments: selected.flatMap((row) =>
        row.creator && this.creatorAssignments.has(row.creator)
          ? [this.creatorAssignments.get(row.creator)!]
          : []
      ),
      creators: selected.flatMap((row) =>
        row.creator && this.creators.has(row.creator) ? [this.creators.get(row.creator)!] : []
      ),
      resources: [...resourceIds].map((id) => this.resources.get(id)!)
    }
  }

  provenance(addresses: string[], panes: string[] = []): Provenance {
    const input = this.parentInputs(addresses, panes)
    const rows = (family: CrewParentClaim['family']) =>
      input.claims
        .filter((row) => row.family === family)
        .map((row) => ({
          id: row.id,
          handle: row.handle,
          pane: row.pane,
          session: row.session,
          process: row.process
        }))
    return { local: rows('local'), remote: rows('remote') }
  }

  activeRemoteAttachmentForPane(pane: string): CrewParentClaim | undefined {
    const candidates = this.parentInputs([], [pane]).claims
    let selected: CrewParentClaim | undefined
    for (const row of candidates) {
      if (
        row.remoteRoute?.active &&
        row.pane &&
        (parsePaneKey(pane)
          ? row.pane.indexOf(':') > 0 && paneKeyMatchSuffix(row.pane) === paneKeyMatchSuffix(pane)
          : row.pane === pane) &&
        (!selected || row.remoteRoute.ordinal > selected.remoteRoute!.ordinal)
      ) {
        selected = row
      }
    }
    return selected
  }

  /** A patched assignment row replaces the copy read as some party's creator. */
  replaceAssignments(rows: Iterable<CrewAssignmentRow>): void {
    for (const row of rows) {
      if (this.creatorAssignments.has(row.id)) {
        this.creatorAssignments.set(row.id, Object.freeze(row))
      }
    }
  }

  private load(addresses: string[], panes: string[]): void {
    const isMissing = (key: string) => !this.covered.has(key)
    const missing = [...addresses, ...panes.map(paneIndexKey)].filter(isMissing)
    if (!missing.length) {
      return
    }
    const input = this.read(
      addresses.filter(isMissing),
      panes.filter((pane) => isMissing(paneIndexKey(pane)))
    )
    if (!input) {
      return
    }
    for (const row of input.claims) {
      const id = JSON.stringify([row.family, row.home, row.id])
      this.claims.set(id, Object.freeze(row))
      addToIndex(this.claimsByKey, id, [
        row.handle,
        row.pane ? paneIndexKey(row.pane) : null,
        row.session ? `orca_session_id:${row.session}` : null,
        `dispatch:${row.id}`
      ])
    }
    for (const row of input.creators) {
      this.creators.set(row.id, Object.freeze(row))
    }
    for (const row of input.creatorAssignments) {
      this.creatorAssignments.set(row.id, Object.freeze(row))
    }
    for (const row of input.resources) {
      this.resources.set(row.id, Object.freeze(row))
      addToIndex(this.resourcesByKey, row.id, [
        row.handle,
        row.pane ? paneIndexKey(row.pane) : null,
        `dispatch:${row.owner}`
      ])
    }
    for (const key of missing) {
      this.covered.add(key)
    }
  }
}

function paneIndexKey(pane: string): string {
  return parsePaneKey(pane) ? `leaf:${paneKeyMatchSuffix(pane)}` : `pane:${pane}`
}

function addToIndex(
  index: Map<string, Set<string>>,
  id: string,
  keys: readonly (string | null)[]
): void {
  for (const key of keys) {
    if (!key) {
      continue
    }
    const ids = index.get(key) ?? new Set<string>()
    ids.add(id)
    index.set(key, ids)
  }
}
