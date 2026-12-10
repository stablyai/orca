import type { SessionWriteOutcome } from './desktop-relay-write-plan'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { diffAcknowledgedEntries } from './workspace-session-acknowledged-entries-diff'
import {
  AcknowledgedSettlementTracker,
  type TouchedHostsSettlementCheck
} from './workspace-session-acknowledged-entries-settlement'
import { structuralValuesEqual } from '../../../../../shared/collections/structural-value-equality'
import { isWorkspaceSessionRecord } from '../../../../../shared/workspace-session/workspace-session-host-records'
import type { WorkspaceSessionEntriesPatch } from '../../../../../shared/workspace-session/workspace-session-entries-patch'
import type { WorkspaceSessionPatch } from '../../../../../shared/workspace-session/workspace-session-state-types'
import type { HostSessionRouting } from './workspace-session-host-persistence'

export type { TouchedHostsSettlementCheck }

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

export function hasUncoveredUnsettled(
  unsettled: ReadonlyMap<ExecutionHostId, ReadonlyMap<string, ReadonlySet<string>>>,
  outputFields: ReadonlySet<string>,
  args: TouchedHostsSettlementCheck
): boolean {
  for (const [hostId, fieldsMap] of unsettled) {
    if (args.isSkippedHost(hostId)) {
      continue
    }
    for (const field of outputFields) {
      const resend = fieldsMap.get(field)
      if (!resend?.size) {
        continue
      }
      const coveredSet = args.entriesByHost.get(hostId)?.[field]
      const coveredRemove = args.removalsByHost.get(hostId)?.[field]
      if (
        [...resend].some(
          (k) =>
            !(coveredSet !== undefined && Object.hasOwn(coveredSet, k)) &&
            !coveredRemove?.includes(k)
        )
      ) {
        return true
      }
    }
  }
  return false
}

export type WorkspaceSessionFieldEntries = Record<string, Record<string, unknown>>

/** What main last acknowledged from this window, per host partition and field. A field main hasn't
 *  acknowledged goes whole; after that only the keys whose values changed travel. */
export class AcknowledgedWorkspaceSessionEntries {
  private readonly byHost = new Map<ExecutionHostId, Map<string, unknown>>()
  // Keys main stored differently, per host and field: they go again even when the window's value didn't change.
  private readonly unsettled = new Map<ExecutionHostId, Map<string, Set<string>>>()
  // A whole-session write replaces main's copy; an acknowledgement that started before it is stale.
  private generation = 0
  private readonly owned = new WeakSet<Record<string, unknown>>()
  private readonly settlement = new AcknowledgedSettlementTracker((hostId, field) =>
    this.hasAcknowledgedField(hostId, field)
  )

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
        this.settlement.acknowledgeWholeFields(hostId, fields)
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
        unsettle: () => this.settlement.unsettle()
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
    return this.settlement.prepareWholeWrite(routing, inputs, patch, hostIds, slices)
  }

  settledHosts(
    routing: HostSessionRouting,
    inputs: readonly string[]
  ): Set<ExecutionHostId> | null {
    return this.settlement.settledHosts(routing, inputs)
  }

  areTouchedHostsSettled(args: TouchedHostsSettlementCheck): boolean {
    return this.settlement.areTouchedHostsSettled(args, (outputFields) =>
      hasUncoveredUnsettled(this.unsettled, outputFields, args)
    )
  }

  /** Main's copy can't be assumed after a failed, fenced or whole-partition write: send whole fields. */
  forget(hostId?: ExecutionHostId, fields?: readonly string[]): void {
    if (hostId === undefined) {
      this.settlement.noteForgetAll()
      this.byHost.clear()
      this.unsettled.clear()
      this.generation += 1
      return
    }
    if (fields) {
      this.settlement.invalidateFields(fields, hostId)
      const host = this.byHost.get(hostId)
      const unsettled = this.unsettled.get(hostId)
      const existed = host ? fields.filter((field) => host.has(field)) : []
      this.settlement.noteForgetHostFields(hostId, existed)
      for (const field of fields) {
        host?.delete(field)
        unsettled?.delete(field)
      }
      return
    }
    this.settlement.noteForgetHost(hostId, this.byHost.get(hostId)?.keys())
    this.byHost.delete(hostId)
    this.unsettled.delete(hostId)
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
      this.settlement.invalidateFields(affectedFields, hostId)
    }
  }

  /** Last value acknowledged by main for a single host partition field (used by write-parity oracle). */
  acknowledgedField(hostId: ExecutionHostId, field: string): unknown {
    return this.byHost.get(hostId)?.get(field)
  }

  hasAcknowledgedField(hostId: ExecutionHostId, field: string): boolean {
    return this.byHost.get(hostId)?.has(field) ?? false
  }

  /** Hosts whose acknowledged record for `field` currently holds `key` (for routing deletions of gone tabs). */
  hostsHoldingKey(field: string, key: string): ExecutionHostId[] {
    const hosts: ExecutionHostId[] = []
    for (const [hostId, fields] of this.byHost) {
      const record = fields.get(field)
      if (isWorkspaceSessionRecord(record) && Object.hasOwn(record, key)) {
        hosts.push(hostId)
      }
    }
    return hosts
  }

  /** Drop hosts this window no longer routes to; forgetting a live one only makes its next write whole. */
  retainHosts(hostIds: ReadonlySet<ExecutionHostId>): void {
    for (const hostId of this.byHost.keys()) {
      if (!hostIds.has(hostId)) {
        this.forget(hostId)
        this.settlement.clearForgottenHost(hostId)
      }
    }
  }
}

/** One window, one copy: the debounced writer diffs against it, and whole-session writes from this
 *  window (set, unload staging) clear it because they replace what main holds. */
export const windowAcknowledgedSessionEntries = new AcknowledgedWorkspaceSessionEntries()
