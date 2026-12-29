import type { SessionWriteOutcome } from './desktop-relay-write-plan'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import {
  isKeyedSessionInput,
  KEYED_OUTPUT_FIELDS,
  keyedWriteHosts,
  TERMINAL_LAYOUTS_KEYED_FIELD
} from './workspace-session-keyed-scopes'
import {
  diffAcknowledgedEntries,
  patchUnifiedTabsWithHostDrawnChatLabels,
  seedAcknowledgedHostBaseline,
  type DrawnChatLabelPatch
} from './workspace-session-acknowledged-entries-diff'
import { structuralValuesEqual } from '../../../../../shared/collections/structural-value-equality'
import { isWorkspaceSessionRecord } from '../../../../../shared/workspace-session/workspace-session-host-records'
import type { WorkspaceSessionEntriesPatch } from '../../../../../shared/workspace-session/workspace-session-entries-patch'
import type { WorkspaceSessionPatch } from '../../../../../shared/workspace-session/workspace-session-state-types'
import type { HostSessionRouting } from './workspace-session-host-persistence'

export type WorkspaceSessionEntriesDiff = {
  patch: WorkspaceSessionEntriesPatch
  /** True when any key in `patch` was forced by `unsettled` (main normalized/unkept it earlier). */
  hasResentKeys?: boolean
  /** Record this slice as what main now holds for its fields; call only after main accepted it. */
  acknowledge: () => void
}

function sameValue(previous: unknown, next: unknown): boolean {
  return previous === next || structuralValuesEqual(previous, next)
}

export type WorkspaceSessionFieldEntries = Record<string, Record<string, unknown>>
type SettledInput = { outputs: ReadonlySet<string>; hostIds: ReadonlySet<ExecutionHostId> }

/** What main last acknowledged from this window, per host partition and field. A field main hasn't
 *  acknowledged goes whole; after that only the keys whose values changed travel. */
export class AcknowledgedWorkspaceSessionEntries {
  private readonly byHost = new Map<ExecutionHostId, Map<string, unknown>>()
  // Keys main stored differently, per host and field: they go again even when the window's value didn't change.
  private readonly unsettled = new Map<ExecutionHostId, Map<string, Set<string>>>()
  // A whole-session write replaces main's copy; an acknowledgement that started before it is stale.
  private generation = 0
  private readonly owned = new WeakSet<Record<string, unknown>>()
  private forgets = 0
  private readonly fieldForgets = new Map<string, number>()
  // Inputs whose whole-path output main holds as this window built it, under `settledRouting`.
  private readonly settled = new Map<string, SettledInput>()
  private settledRouting: HostSessionRouting | null = null

  diff(hostId: ExecutionHostId, slice: WorkspaceSessionPatch): WorkspaceSessionEntriesDiff {
    const acknowledged = this.byHost.get(hostId)
    const generation = this.generation
    const patch: WorkspaceSessionEntriesPatch = { fields: {}, entries: {} }
    let hasResentKeys = false
    const sliceFields: Record<string, unknown> = slice
    const fields = Object.keys(slice)
    for (const field of fields) {
      const value = sliceFields[field]
      if (!acknowledged?.has(field)) {
        Reflect.set(patch.fields, field, value)
        continue
      }
      const previous = acknowledged.get(field)
      if (isWorkspaceSessionRecord(value) && isWorkspaceSessionRecord(previous)) {
        const set: Record<string, unknown> = {}
        let changed = false
        const resend = this.unsettled.get(hostId)?.get(field)
        for (const [key, entry] of Object.entries(value)) {
          const isResent = Boolean(resend?.has(key))
          if (!Object.hasOwn(previous, key) || isResent || !sameValue(previous[key], entry)) {
            set[key] = entry
            changed = true
            if (isResent) {
              hasResentKeys = true
            }
          }
        }
        const remove = Object.keys(previous).filter((key) => !Object.hasOwn(value, key))
        if (changed || remove.length > 0) {
          Reflect.set(patch.entries, field, { set, remove })
        }
        continue
      }
      if (!sameValue(previous, value)) {
        Reflect.set(patch.fields, field, value)
      }
    }
    return {
      patch,
      ...(hasResentKeys ? { hasResentKeys } : {}),
      acknowledge: () => {
        if (generation !== this.generation) {
          return
        }
        let host = this.byHost.get(hostId)
        if (!host) {
          host = new Map()
          this.byHost.set(hostId, host)
        }
        const unsettled = this.unsettled.get(hostId)
        for (const field of fields) {
          host.set(field, sliceFields[field])
          unsettled?.delete(field)
        }
      }
    }
  }

  diffEntries(
    hostId: ExecutionHostId,
    fieldEntries: WorkspaceSessionFieldEntries,
    removals?: Readonly<Record<string, readonly string[]>>,
    globalFields?: WorkspaceSessionPatch
  ): WorkspaceSessionEntriesDiff | null {
    return diffAcknowledgedEntries(
      {
        byHost: this.byHost,
        unsettled: this.unsettled,
        owned: this.owned,
        getGeneration: () => this.generation,
        unsettle: () => this.unsettle()
      },
      hostId,
      fieldEntries,
      removals,
      globalFields
    )
  }

  prepareWholeWrite(
    routing: HostSessionRouting,
    inputs: readonly string[],
    patch: WorkspaceSessionPatch,
    hostIds: ReadonlySet<ExecutionHostId>,
    slices: Partial<Record<ExecutionHostId, WorkspaceSessionPatch>>
  ): (written: Promise<SessionWriteOutcome | void>) => void {
    const mark = this.forgets
    const outputs = new Set(Object.keys(patch))
    const fieldMarks = new Map<string, number>()
    for (const field of outputs) {
      fieldMarks.set(field, this.fieldForgets.get(field) ?? 0)
    }
    this.supersede(outputs, hostIds)
    return (written) => {
      void written.then(
        (outcome) => {
          if (outcome?.pendingFields?.length) {
            this.unsettle()
          } else if (mark === this.forgets) {
            if (routing !== this.settledRouting) {
              this.settled.clear()
            }
            this.settledRouting = routing
            for (const input of inputs) {
              if (!isKeyedSessionInput(input)) {
                continue
              }
              const inputOutputs =
                input !== TERMINAL_LAYOUTS_KEYED_FIELD && outputs.has(TERMINAL_LAYOUTS_KEYED_FIELD)
                  ? new Set([...outputs].filter((field) => field !== TERMINAL_LAYOUTS_KEYED_FIELD))
                  : outputs
              const forgotten = [...inputOutputs].some(
                (field) => (this.fieldForgets.get(field) ?? 0) !== (fieldMarks.get(field) ?? 0)
              )
              const hosts = forgotten ? null : keyedWriteHosts(input, hostIds, slices)
              if (hosts) {
                this.settled.set(input, { outputs: inputOutputs, hostIds: hosts })
              }
            }
          }
        },
        () => this.unsettle()
      )
    }
  }

  // A narrower whole write can invalidate other inputs that share its outputs.
  private supersede(outputs: ReadonlySet<string>, hostIds: ReadonlySet<ExecutionHostId>): void {
    for (const [input, settled] of this.settled) {
      if (
        [...outputs].some((field) => settled.outputs.has(field)) &&
        [...settled.hostIds].some((hostId) => !hostIds.has(hostId))
      ) {
        this.settled.delete(input)
      }
    }
  }

  private unsettle(): void {
    this.forgets += 1
    this.settled.clear()
  }

  settledHosts(
    routing: HostSessionRouting,
    inputs: readonly string[]
  ): Set<ExecutionHostId> | null {
    if (routing !== this.settledRouting) {
      return null
    }
    const hostIds = new Set<ExecutionHostId>()
    for (const input of inputs) {
      const settled = this.settled.get(input)
      if (!settled) {
        return null
      }
      settled.hostIds.forEach((hostId) => hostIds.add(hostId))
    }
    return hostIds
  }

  private invalidateSettlement(fields: readonly string[]): void {
    const affected = fields.filter((field) => KEYED_OUTPUT_FIELDS.has(field))
    if (affected.length === 0) {
      return
    }

    // Why: per-tab layout normalizations must not void an in-flight save's unrelated (title) settlement.
    for (const field of affected) {
      this.fieldForgets.set(field, (this.fieldForgets.get(field) ?? 0) + 1)
    }

    for (const [input, settled] of this.settled) {
      if (affected.some((field) => settled.outputs.has(field))) {
        this.settled.delete(input)
      }
    }
  }

  /** Main's copy can't be assumed after a failed, fenced or whole-partition write: send whole fields. */
  forget(hostId?: ExecutionHostId, fields?: readonly string[]): void {
    if (fields) {
      this.invalidateSettlement(fields)
    } else {
      this.unsettle()
    }
    if (hostId === undefined) {
      this.byHost.clear()
      this.unsettled.clear()
      this.generation += 1
    } else if (fields) {
      const host = this.byHost.get(hostId)
      const unsettled = this.unsettled.get(hostId)
      for (const field of fields) {
        host?.delete(field)
        unsettled?.delete(field)
      }
    } else {
      this.byHost.delete(hostId)
      this.unsettled.delete(hostId)
    }
  }

  /** Only these keys of a keyed field go again; main keeps its copy of the rest. */
  forgetEntries(
    hostId: ExecutionHostId,
    entries: Readonly<Record<string, readonly string[]>>
  ): void {
    const host = this.byHost.get(hostId)
    if (!host) {
      return
    }
    const affectedFields: string[] = []
    let unsettled = this.unsettled.get(hostId)
    for (const [field, keys] of Object.entries(entries)) {
      if (!isWorkspaceSessionRecord(host.get(field))) {
        host.delete(field)
        unsettled?.delete(field)
        affectedFields.push(field)
        continue
      }
      if (keys.length === 0) {
        continue
      }
      affectedFields.push(field)
      if (!unsettled) {
        unsettled = new Map()
        this.unsettled.set(hostId, unsettled)
      }
      const resend = new Set(unsettled.get(field))
      for (const key of keys) {
        resend.add(key)
      }
      unsettled.set(field, resend)
    }
    if (affectedFields.length > 0) {
      this.invalidateSettlement(affectedFields)
    }
  }

  /** Whether main did not keep what this window last sent for the field (or one key of it). */
  isUnkept(field: string, hostId?: ExecutionHostId, key?: string): boolean {
    return [...this.unsettled].some(([host, fields]) => {
      const keys = fields.get(field)
      return (
        (hostId === undefined || host === hostId) &&
        keys !== undefined &&
        (key === undefined ? keys.size > 0 : keys.has(key))
      )
    })
  }

  /** Seed a host's baseline from what main returned on `session:get` so the first post-hydration save diffs instead of sending whole fields. */
  seed(hostId: ExecutionHostId, session: WorkspaceSessionPatch): void {
    this.byHost.set(hostId, seedAcknowledgedHostBaseline(session))
    this.unsettled.delete(hostId)
    this.unsettle()
  }

  /** Mirror host-computed `agent-session` chat labels into the baseline so startup label reconciliation does not echo them back. */
  acknowledgeDrawnChatLabels(
    hostId: ExecutionHostId,
    labels: readonly DrawnChatLabelPatch[]
  ): void {
    const host = this.byHost.get(hostId)
    const raw = host?.get('unifiedTabs')
    if (!host || !isWorkspaceSessionRecord(raw)) {
      return
    }
    const next = patchUnifiedTabsWithHostDrawnChatLabels(raw, labels, this.owned.has(raw))
    if (next && next !== raw) {
      this.owned.add(next)
      host.set('unifiedTabs', next)
    }
  }

  /** Last value acknowledged by main for a single host partition field (used by write-parity oracle). */
  acknowledgedField(hostId: ExecutionHostId, field: string): unknown {
    return this.byHost.get(hostId)?.get(field)
  }

  /** Drop hosts this window no longer routes to; forgetting a live one only makes its next write whole. */
  retainHosts(hostIds: ReadonlySet<ExecutionHostId>): void {
    for (const hostId of this.byHost.keys()) {
      if (!hostIds.has(hostId)) {
        this.forget(hostId)
      }
    }
  }
}

/** One window, one copy: the debounced writer diffs against it, and whole-session writes from this
 *  window (set, unload staging) clear it because they replace what main holds. */
export const windowAcknowledgedSessionEntries = new AcknowledgedWorkspaceSessionEntries()
