// Compares sliced command loads and sliced window view merges against a full-partition load.

import { randomUUID } from 'node:crypto'
import {
  diffJsonValues,
  diffStringSets,
  MAX_LAYOUT_CACHE_ORACLE_WORKSPACES
} from '../../../../shared/workspace-layout/layout-cache-oracle-diff'
import { workspaceKeys } from '../../../../shared/workspace-layout/persistence/workspace-layout-load'
import { isLayoutSessionField } from '../../../../shared/workspace-layout/persistence/workspace-layout-beside'
import type { TouchedSessionRecords } from '../../../../shared/workspace-layout/persistence/workspace-layout-record-patch'
import type { LoadedWorkspaceLayout } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import type { SessionRefsIndex } from '../../../../shared/workspace-layout/persistence/workspace-layout-session-refs-cache'
import type { LayoutEffects } from '../../../../shared/workspace-layout/workspace-layout-command-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import {
  failMainLayoutCacheOracle,
  isMainLayoutCacheOracleEnabled
} from '../../../runtime/terminal/surface/layout-cache-oracle-gate'

export type CommandClock = {
  mintId: () => string
  mintLeafId: () => string
  now: () => number
}

type SlicedChangeResult<T> = {
  value: T
  session: WorkspaceSessionState | null
  views?: unknown
  effects?: LayoutEffects
  workspaces?: ReadonlySet<string>
}

export type RecordedCommandClock = CommandClock & {
  replay: () => CommandClock
}

let oraclePhase: 'idle' | 'sliced' | 'full' = 'idle'
let activeClock: CommandClock | null = null
let slicedUsed = false

export function isReplayingFullSlicedOracle(): boolean {
  return oraclePhase === 'full'
}

export function noteSliceUsedForOracle(): void {
  if (oraclePhase === 'sliced') {
    slicedUsed = true
  }
}

export function oracleMintId(): string {
  return activeClock ? activeClock.mintId() : randomUUID()
}

export function oracleMintLeafId(): string {
  return activeClock ? activeClock.mintLeafId() : randomUUID()
}

export function oracleNow(): number {
  return activeClock ? activeClock.now() : Date.now()
}

export function shouldStartSlicedOracle(session: WorkspaceSessionState): boolean {
  return (
    oraclePhase === 'idle' && isMainLayoutCacheOracleEnabled() && shouldCheckSlicedSession(session)
  )
}

export function shouldCheckSlicedSession(session: WorkspaceSessionState): boolean {
  return workspaceKeys(session).length <= MAX_LAYOUT_CACHE_ORACLE_WORKSPACES
}

export function createRecordedCommandClock(): RecordedCommandClock {
  const mintedIds: string[] = []
  const mintedLeafIds: string[] = []
  const timestamps: number[] = []
  return {
    mintId: () => {
      const id = randomUUID()
      mintedIds.push(id)
      return id
    },
    mintLeafId: () => {
      const id = randomUUID()
      mintedLeafIds.push(id)
      return id
    },
    now: () => {
      const value = Date.now()
      timestamps.push(value)
      return value
    },
    replay: () => {
      let idAt = 0
      let leafAt = 0
      let nowAt = 0
      return {
        mintId: () => (idAt < mintedIds.length ? mintedIds[idAt++]! : randomUUID()),
        mintLeafId: () => (leafAt < mintedLeafIds.length ? mintedLeafIds[leafAt++]! : randomUUID()),
        now: () => (nowAt < timestamps.length ? timestamps[nowAt++]! : Date.now())
      }
    }
  }
}

export function verifySlicedCommandChange<T>(
  check: string,
  context: string,
  actual: SlicedChangeResult<T>,
  expected: SlicedChangeResult<T>
): void {
  const diffs: string[] = [
    ...diffJsonValues('value', actual.value, expected.value),
    ...diffJsonValues('session', actual.session, expected.session),
    ...diffJsonValues('views', actual.views, expected.views),
    ...diffJsonValues('effects', actual.effects, expected.effects)
  ]
  if (actual.workspaces !== undefined || expected.workspaces !== undefined) {
    if (actual.workspaces === undefined || expected.workspaces === undefined) {
      diffs.push(
        `workspaces: incremental ${actual.workspaces ? 'set' : 'undefined'} != full ${expected.workspaces ? 'set' : 'undefined'}`
      )
    } else {
      const setDiff = diffStringSets('workspaces', actual.workspaces, expected.workspaces)
      if (setDiff) {
        diffs.push(setDiff)
      }
    }
  }
  if (diffs.length > 0) {
    failMainLayoutCacheOracle(check, context, diffs)
  }
}

function touchedLayoutRecordSummary(
  touched: TouchedSessionRecords | undefined
): Record<string, string[] | null> | undefined {
  if (!touched) {
    return undefined
  }
  const summary: Record<string, string[] | null> = {}
  for (const [field, keys] of touched) {
    if (isLayoutSessionField(field)) {
      summary[field] = keys ? [...keys].sort() : null
    }
  }
  return summary
}

function layoutSessionFields(session: WorkspaceSessionState): Record<string, unknown> {
  const layoutOnly: Record<string, unknown> = {}
  for (const [field, value] of Object.entries(session)) {
    if (isLayoutSessionField(field)) {
      layoutOnly[field] = value
    }
  }
  return layoutOnly
}

export function verifySlicedWindowViewMerge(
  context: string,
  actual: { session: WorkspaceSessionState; touched?: TouchedSessionRecords },
  expected: { session: WorkspaceSessionState; touched?: TouchedSessionRecords }
): void {
  const diffs: string[] = [
    ...diffJsonValues(
      'session',
      layoutSessionFields(actual.session),
      layoutSessionFields(expected.session)
    ),
    ...diffJsonValues(
      'touched',
      touchedLayoutRecordSummary(actual.touched),
      touchedLayoutRecordSummary(expected.touched)
    )
  ]
  if (diffs.length > 0) {
    failMainLayoutCacheOracle('window-save-view-slice', context, diffs)
  }
}

export function verifyCachedSessionRefsIndex(
  session: WorkspaceSessionState,
  actual: SessionRefsIndex,
  fresh: () => SessionRefsIndex | null
): void {
  if (!isMainLayoutCacheOracleEnabled() || !shouldCheckSlicedSession(session)) {
    return
  }
  const expected = fresh()
  if (!expected) {
    failMainLayoutCacheOracle('session-refs-cache', `size=${actual.size}`, [
      'cached refs present when fresh refs returned null'
    ])
    return
  }
  const diffs: string[] = []
  const keyDiff = diffStringSets('keys', actual.keys(), expected.keys())
  if (keyDiff) {
    diffs.push(keyDiff)
  }
  for (const key of new Set([...actual.keys(), ...expected.keys()])) {
    if (diffs.length >= 8) {
      break
    }
    const actualRefs = actual.get(key)
    const expectedRefs = expected.get(key)
    const refDiff = diffStringSets(
      `refs[${JSON.stringify(key)}]`,
      actualRefs ?? [],
      expectedRefs ?? []
    )
    if (refDiff) {
      diffs.push(refDiff)
    }
  }
  if (diffs.length > 0) {
    failMainLayoutCacheOracle('session-refs-cache', `size=${actual.size}`, diffs)
  }
}

export function verifyCachedCommandSlice(
  context: string,
  actual: { loaded: LoadedWorkspaceLayout; slice: WorkspaceSessionState },
  fresh: () => { loaded: LoadedWorkspaceLayout; slice: WorkspaceSessionState } | null
): void {
  if (!isMainLayoutCacheOracleEnabled()) {
    return
  }
  const expected = fresh()
  if (!expected) {
    failMainLayoutCacheOracle('command-slice-cache', context, [
      'cached command slice hit when fresh load returned null'
    ])
    return
  }
  const diffs: string[] = [
    ...diffJsonValues('loaded', actual.loaded, expected.loaded),
    ...diffJsonValues('slice', actual.slice, expected.slice)
  ]
  if (diffs.length > 0) {
    failMainLayoutCacheOracle('command-slice-cache', context, diffs)
  }
}

export function runWithSlicedOracle<T, Result extends SlicedChangeResult<T>>(
  check: string,
  context: string,
  run: () => Result
): Result {
  const clock = createRecordedCommandClock()
  const prevClock = activeClock
  oraclePhase = 'sliced'
  activeClock = clock
  slicedUsed = false
  let actual: Result
  try {
    actual = run()
  } catch (error) {
    oraclePhase = 'idle'
    activeClock = prevClock
    throw error
  }
  const usedSlice = slicedUsed
  if (!usedSlice) {
    oraclePhase = 'idle'
    activeClock = prevClock
    return actual
  }
  oraclePhase = 'full'
  activeClock = clock.replay()
  let expected: Result
  try {
    expected = run()
  } finally {
    oraclePhase = 'idle'
    activeClock = prevClock
  }
  verifySlicedCommandChange(check, context, actual, expected)
  return actual
}
