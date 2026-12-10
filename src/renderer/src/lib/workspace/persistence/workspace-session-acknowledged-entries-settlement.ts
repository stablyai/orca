import type { SessionWriteOutcome } from './desktop-relay-write-plan'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import {
  isKeyedSessionInput,
  KEYED_OUTPUT_FIELDS,
  keyedOutputFieldsForInputs,
  keyedWriteHosts,
  resolveMainOwnedSettledOutputs
} from './workspace-session-keyed-scopes'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import type { WorkspaceSessionPatch } from '../../../../../shared/workspace-session/workspace-session-state-types'
import type { HostSessionRouting } from './workspace-session-host-persistence'
import type { WorkspaceSessionFieldEntries } from './workspace-session-acknowledged-entries'

type SettledInput = { outputs: ReadonlySet<string>; hostIds: Set<ExecutionHostId> }

export type TouchedHostsSettlementCheck = {
  routing: HostSessionRouting
  inputs: readonly string[]
  touchedHosts: ReadonlySet<ExecutionHostId>
  hostInputs: ReadonlyMap<ExecutionHostId, ReadonlySet<string>>
  entriesByHost: ReadonlyMap<ExecutionHostId, WorkspaceSessionFieldEntries>
  removalsByHost: ReadonlyMap<ExecutionHostId, Record<string, string[]>>
  /** Per-host whole field values this write carries; they replace main's copy outright. */
  fieldsByHost: ReadonlyMap<ExecutionHostId, WorkspaceSessionPatch>
  isSkippedHost: (hostId: ExecutionHostId) => boolean
}

type PrepareWholeMarks = {
  outputs: ReadonlySet<string>
  hostIds: ReadonlySet<ExecutionHostId>
  slices: Partial<Record<ExecutionHostId, WorkspaceSessionPatch>>
  fieldMarks: ReadonlyMap<string, number>
  hostMarks: ReadonlyMap<ExecutionHostId, number>
}

function getOrCreate<K, V>(map: Map<K, V>, key: K, create: () => V): V {
  const existing = map.get(key)
  if (existing) {
    return existing
  }
  const created = create()
  map.set(key, created)
  return created
}

/** Tracks per-host keyed-write settlement and forget marks under `settledRouting`. */
export class AcknowledgedSettlementTracker {
  private forgets = 0
  private readonly fieldForgets = new Map<string, number>()
  private readonly hostForgets = new Map<ExecutionHostId, number>()
  private readonly forgottenHosts = new Set<ExecutionHostId>()
  private readonly forgottenHostFields = new Map<ExecutionHostId, Set<string>>()
  private readonly settled = new Map<string, SettledInput>()
  private settledRouting: HostSessionRouting | null = null

  constructor(
    private readonly hasAcknowledgedField: (hostId: ExecutionHostId, field: string) => boolean
  ) {}

  private hasStaleOmitted(
    hostId: ExecutionHostId,
    fields: Iterable<string>,
    slices: Partial<Record<ExecutionHostId, WorkspaceSessionPatch>>
  ): boolean {
    const slice = slices[hostId]
    return [...fields].some(
      (f) => this.hasAcknowledgedField(hostId, f) && !(slice && Object.hasOwn(slice, f))
    )
  }

  acknowledgeWholeFields(hostId: ExecutionHostId, fields: readonly string[]): void {
    const forgotten = this.forgottenHostFields.get(hostId)
    fields.forEach((field) => forgotten?.delete(field))
    if (forgotten?.size === 0) {
      this.forgottenHostFields.delete(hostId)
    }
    if (fields.length > 0) {
      this.forgottenHosts.delete(hostId)
    }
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
    const fieldMarks = new Map([...outputs].map((f) => [f, this.fieldForgets.get(f) ?? 0]))
    const hostMarks = new Map<ExecutionHostId, number>()
    if (ORCA_LAYOUT_OWNER_IS_MAIN) {
      hostIds.forEach((hostId) => {
        hostMarks.set(hostId, this.hostForgets.get(hostId) ?? 0)
      })
    }
    const marks: PrepareWholeMarks = {
      outputs,
      hostIds,
      slices,
      fieldMarks,
      hostMarks
    }
    this.supersede(marks)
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
            this.applySettledInputs(inputs, marks)
          }
        },
        () => this.unsettle()
      )
    }
  }

  private applySettledInputs(inputs: readonly string[], marks: PrepareWholeMarks): void {
    const { outputs, hostIds, slices, fieldMarks, hostMarks } = marks
    for (const input of inputs) {
      const candidateHosts = isKeyedSessionInput(input)
        ? keyedWriteHosts(input, hostIds, slices)
        : null
      if (!candidateHosts) {
        continue
      }
      if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
        if (
          ![...outputs].some((f) => (this.fieldForgets.get(f) ?? 0) !== (fieldMarks.get(f) ?? 0))
        ) {
          this.settled.set(input, { outputs, hostIds: new Set(candidateHosts) })
        }
        continue
      }
      const inputOutputs = resolveMainOwnedSettledOutputs(input, outputs)
      const nextHostIds = new Set(
        [...candidateHosts].filter((hostId) => {
          // A field main normalized in flight lands in forgottenHostFields, checked per write.
          return (
            (this.hostForgets.get(hostId) ?? 0) === (hostMarks.get(hostId) ?? 0) &&
            !this.hasStaleOmitted(hostId, inputOutputs, slices)
          )
        })
      )
      if (nextHostIds.size === 0) {
        continue
      }
      const existing = this.settled.get(input)
      if (existing) {
        nextHostIds.forEach((h) => existing.hostIds.add(h))
        existing.outputs = new Set([...existing.outputs, ...inputOutputs])
      } else {
        this.settled.set(input, { outputs: inputOutputs, hostIds: nextHostIds })
      }
    }
  }

  private deleteHostFromSettled(
    hostId: ExecutionHostId,
    predicate?: (s: SettledInput) => boolean
  ): void {
    for (const [input, settled] of this.settled) {
      if (predicate && !predicate(settled)) {
        continue
      }
      settled.hostIds.delete(hostId)
      if (settled.hostIds.size === 0) {
        this.settled.delete(input)
      }
    }
  }

  private supersede({ outputs, hostIds, slices }: PrepareWholeMarks): void {
    for (const [input, settled] of this.settled) {
      const overlapping = [...outputs].filter((field) => settled.outputs.has(field))
      if (overlapping.length === 0) {
        continue
      }
      if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
        if ([...settled.hostIds].some((hostId) => !hostIds.has(hostId))) {
          this.settled.delete(input)
        }
        continue
      }
      settled.hostIds.forEach((h) => {
        if (!hostIds.has(h) || this.hasStaleOmitted(h, overlapping, slices)) {
          settled.hostIds.delete(h)
        }
      })
      if (settled.hostIds.size === 0) {
        this.settled.delete(input)
      }
    }
  }

  unsettle(): void {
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

  areTouchedHostsSettled(
    args: TouchedHostsSettlementCheck,
    hasUncovered: (outputFields: ReadonlySet<string>) => boolean
  ): boolean {
    const outputFields =
      args.routing === this.settledRouting ? keyedOutputFieldsForInputs(args.inputs) : null
    if (!outputFields?.size) {
      return false
    }
    const allInputsSettled = args.inputs.every((i) => Boolean(this.settled.get(i)?.hostIds.size))
    const allTouchedSettled =
      allInputsSettled &&
      [...args.touchedHosts].every((hostId) => {
        const inputs = args.hostInputs.get(hostId)
        return (
          Boolean(inputs?.size) &&
          [...inputs!].every((i) => this.settled.get(i)?.hostIds.has(hostId))
        )
      })
    if (!allTouchedSettled || [...this.forgottenHosts].some((h) => !args.isSkippedHost(h))) {
      return false
    }
    // Entries only patch a copy main acknowledged; without one the whole path sends the field whole.
    for (const hostId of args.touchedHosts) {
      const fields = new Set([
        ...Object.keys(args.entriesByHost.get(hostId) ?? {}),
        ...Object.keys(args.removalsByHost.get(hostId) ?? {})
      ])
      if ([...fields].some((field) => !this.hasAcknowledgedField(hostId, field))) {
        return false
      }
    }
    const hasForgottenField = [...this.forgottenHostFields].some(([hostId, fields]) => {
      const carried = args.fieldsByHost.get(hostId)
      return (
        !args.isSkippedHost(hostId) &&
        [...outputFields].some(
          (field) => fields.has(field) && !(carried && Object.hasOwn(carried, field))
        )
      )
    })
    return !hasForgottenField && !hasUncovered(outputFields)
  }

  invalidateFields(fields: readonly string[], hostId?: ExecutionHostId): void {
    const affected = fields.filter((field) => KEYED_OUTPUT_FIELDS.has(field))
    if (affected.length === 0) {
      return
    }
    if (ORCA_LAYOUT_OWNER_IS_MAIN) {
      affected.forEach((f) => this.fieldForgets.set(f, (this.fieldForgets.get(f) ?? 0) + 1))
      if (hostId !== undefined) {
        // Per-field forgets are enforced per write: entry diffs refuse unacknowledged fields and
        // areTouchedHostsSettled refuses forgotten ones the write does not carry whole.
        return
      }
    } else {
      this.forgets += 1
    }
    for (const [input, settled] of this.settled) {
      if (affected.some((f) => settled.outputs.has(f))) {
        this.settled.delete(input)
      }
    }
  }

  noteForgetAll(): void {
    this.unsettle()
    this.forgottenHosts.clear()
    this.forgottenHostFields.clear()
    this.hostForgets.clear()
  }

  noteForgetHost(hostId: ExecutionHostId, previousFields?: Iterable<string>): void {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      this.unsettle()
      return
    }
    this.hostForgets.set(hostId, (this.hostForgets.get(hostId) ?? 0) + 1)
    this.deleteHostFromSettled(hostId)
    const fields = previousFields ? [...previousFields] : []
    if (fields.length > 0) {
      this.noteForgetHostFields(hostId, fields)
    } else {
      this.forgottenHosts.add(hostId)
    }
  }

  noteForgetHostFields(hostId: ExecutionHostId, existingFields: readonly string[]): void {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN || existingFields.length === 0) {
      return
    }
    const set = getOrCreate(this.forgottenHostFields, hostId, () => new Set())
    existingFields.forEach((field) => set.add(field))
  }

  clearForgottenHost(hostId: ExecutionHostId): void {
    this.forgottenHosts.delete(hostId)
    this.forgottenHostFields.delete(hostId)
  }
}
