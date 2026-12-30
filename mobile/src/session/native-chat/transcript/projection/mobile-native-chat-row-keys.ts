import { useLayoutEffect, useMemo, useRef } from 'react'
import { setBoundedScopeCacheEntry } from '../../../../../../src/shared/native-chat/input/composer/native-chat-scope-cache'
import { NATIVE_CHAT_PENDING_SEND_LIMIT } from '../../../../../../src/shared/native-chat/transcript/pending-sends/native-chat-pending-sends'
import { imageSourceFoldTargets } from '../../composer/drafts/mobile-native-chat-draft-reconcile'
import { MAX_CACHED_TRANSCRIPTS } from '../persistence/mobile-native-chat-transcript-cache'
import {
  distinctMobileNativeChatRunIdentities,
  sameMobileNativeChatRun,
  updateMobileNativeChatRunDescriptors,
  type MobileNativeChatRunHistory,
  type MobileNativeChatRunPresentation
} from './mobile-native-chat-run-descriptors'
import {
  isSubagentGroupBlock,
  isToolResultBlock,
  type NativeChatBlock,
  type NativeChatMessage
} from '../../../../../../src/shared/native-chat/native-chat-types'

// Keep physical row keys when older messages join a folded run; the folded message id alone would remount it.
export type MobileNativeChatRowKeys = {
  scope: string
  messages: readonly NativeChatMessage[]
  keyOf: (message: NativeChatMessage) => string
  current: (key: string) => string | undefined
  placement: (key: string) => string
}

export type MobileNativeChatRowSources = { identity: string[]; content: string[] }
type Sources = MobileNativeChatRowSources

export type MobileNativeChatAssignedRows = {
  rows: readonly NativeChatMessage[]
  messages: readonly NativeChatMessage[]
  keyById: ReadonlyMap<string, string>
  sources?: readonly Sources[]
  prepareSources?: () => readonly Sources[]
}
type Assigned = MobileNativeChatAssignedRows

// Block object identity survives folding and identifies its source message.
function blockOwners(messages: readonly NativeChatMessage[]): Map<NativeChatBlock, string> {
  const owners = new Map<NativeChatBlock, string>()
  for (const message of messages) {
    for (const block of message.blocks) {
      if (!owners.has(block)) {
        owners.set(block, message.id)
      }
    }
  }
  return owners
}

// Use assistant/calls for run identity; results are content only and cannot inherit its key. Rosters use group identity.
function sourcesOf(row: NativeChatMessage, owners: Map<NativeChatBlock, string>): Sources {
  const own = new Set<string>()
  const results = new Set<string>()
  for (const block of row.blocks) {
    const owner = owners.get(block)
    if (isSubagentGroupBlock(block)) {
      own.add(`subagent-group:${block.groupId}`)
    } else if (owner !== undefined && isToolResultBlock(block)) {
      results.add(`result:${owner}`)
    } else if (owner !== undefined) {
      own.add(`body:${owner}`)
    }
  }
  const content = [...own, ...results]
  const identity = own.size > 0 ? [...own] : results.size > 0 ? [...results] : [`body:${row.id}`]
  return { identity, content: content.length > 0 ? content : identity }
}

export function prepareMobileNativeChatRowSources(messages: readonly NativeChatMessage[]) {
  let owners: Map<NativeChatBlock, string> | undefined
  const cache = new WeakMap<NativeChatMessage, Sources>()
  return (row: NativeChatMessage): Sources => {
    let sources = cache.get(row)
    if (!sources) {
      sources = sourcesOf(row, (owners ??= blockOwners(messages)))
      cache.set(row, sources)
    }
    return sources
  }
}

// Keep this saved callback out of the memo's closure, which also captures the previous assignment.
function deferRowSources(
  rows: readonly NativeChatMessage[],
  sourceOf: (row: NativeChatMessage) => Sources
): () => Sources[] {
  return () => rows.map(sourceOf)
}

function sourcesByRow(
  rows: readonly NativeChatMessage[],
  messages: readonly NativeChatMessage[],
  scopeOf?: (row: NativeChatMessage) => string | undefined
): Sources[] {
  const owners = blockOwners(messages)
  return rows.map((row) => {
    const sources = sourcesOf(row, owners)
    if (!scopeOf) {
      return sources
    }
    const scoped = (source: string) => `${source}\0${scopeOf(row) ?? ''}`
    return { identity: sources.identity.map(scoped), content: sources.content.map(scoped) }
  })
}

const NO_MOVES: ReadonlyMap<string, string | undefined> = new Map()

function sameRowIds(
  previous: readonly NativeChatMessage[],
  rows: readonly NativeChatMessage[]
): boolean {
  return (
    previous.length === rows.length && previous.every((row, index) => row.id === rows[index]!.id)
  )
}

export function assignMobileNativeChatRowKeys(
  previous: Assigned | null,
  rows: readonly NativeChatMessage[],
  messages: readonly NativeChatMessage[],
  fresh?: () => string,
  scopeOf?: (row: NativeChatMessage) => string | undefined,
  preparedSources?: () => readonly Sources[]
): Pick<Assigned, 'sources'> & {
  keyById: ReadonlyMap<string, string>
  moved: ReadonlyMap<string, string | undefined>
} {
  if (!fresh && previous && sameRowIds(previous.rows, rows)) {
    return { keyById: previous.keyById, moved: NO_MOVES }
  }
  const keyById = new Map<string, string>()
  const taken = new Set<string>()
  const take = (row: NativeChatMessage, key: string): void => {
    keyById.set(row.id, key)
    taken.add(key)
  }
  const ids = new Set(rows.map((row) => row.id))
  let before: readonly Sources[] = []
  let now: readonly Sources[] | undefined
  const current = () => (now ??= preparedSources?.() ?? sourcesByRow(rows, messages, scopeOf))
  if (fresh) {
    current()
  }
  if (!fresh && previous?.rows.every((row) => ids.has(row.id))) {
    for (const row of rows) {
      const key = previous.keyById.get(row.id)
      if (key !== undefined) {
        take(row, key)
      }
    }
  } else if (previous) {
    before =
      previous.sources ??
      previous.prepareSources?.() ??
      sourcesByRow(previous.rows, previous.messages)
    current()
    const was = new Map<string, number>()
    before.forEach(({ identity }, at) => identity.forEach((source) => was.set(source, at)))
    // Inherit only one unclaimed origin key; ambiguous origins must not create duplicate row keys.
    const origins = current().map(
      ({ identity }) => new Set(identity.flatMap((s) => was.get(s) ?? []))
    )
    const heirs = new Map<number, number>()
    origins.forEach((from) => from.forEach((at) => heirs.set(at, (heirs.get(at) ?? 0) + 1)))
    origins.forEach((from, at) => {
      const [origin] = from
      const only = origin !== undefined && from.size === 1 && heirs.get(origin) === 1
      const key = only ? previous.keyById.get(previous.rows[origin]!.id) : undefined
      if (key !== undefined) {
        take(rows[at]!, key)
      }
    })
  }
  for (const row of rows.filter((unkeyed) => !keyById.has(unkeyed.id))) {
    let key = fresh?.() ?? row.id
    for (let n = 1; taken.has(key); n += 1) {
      key = `${row.id}~${n}`
    }
    take(row, key)
  }
  // Redirect lost keys to rows absorbing their identity; orphan results cannot keep a run alive after its last call leaves.
  const drawnAt = new Map<string, number>()
  now?.forEach(({ identity, content }, at) => {
    if (!identity[0]!.startsWith('result:')) {
      content.forEach((s) => {
        if (!drawnAt.has(s)) {
          drawnAt.set(s, at)
        }
      })
    }
  })
  const moved = new Map<string, string | undefined>()
  before.forEach(({ content }, at) => {
    const key = previous?.keyById.get(previous.rows[at]!.id)
    if (key !== undefined && !taken.has(key)) {
      const holder = rows[Math.min(...content.map((s) => drawnAt.get(s) ?? Infinity))]
      moved.set(key, holder && keyById.get(holder.id))
    }
  })
  return { keyById, moved, ...(now ? { sources: now } : {}) }
}

// The hold may outlast the render that retires a terminal echo. Keep a bounded
// set of confirmed redirects in this chat, separate from the physical row keys.
function confirmedEchoKeys(
  previous: ReadonlyMap<string, string> | undefined,
  landed: ReadonlyMap<string, string> | undefined,
  { keyById, moved }: ReturnType<typeof assignMobileNativeChatRowKeys>,
  messages: readonly NativeChatMessage[]
): ReadonlyMap<string, string> | undefined {
  if (!landed && (!previous?.size || !moved.size)) {
    return previous
  }
  const echoes = new Map(previous)
  let folded: Map<string, string> | undefined
  for (const [id, key] of previous ?? []) {
    if (!moved.has(key)) {
      continue
    }
    // A source-only photo row can fold into its caption after the preview has landed.
    const next =
      moved.get(key) ?? keyById.get((folded ??= imageSourceFoldTargets(messages)).get(key) ?? '')
    if (next) {
      echoes.set(key, next)
      echoes.set(id, next)
    } else {
      echoes.delete(id)
    }
  }
  landed?.forEach((rowId, id) => {
    const key = keyById.get(rowId)
    if (key) {
      echoes.set(id, key)
    }
  })
  while (echoes.size > NATIVE_CHAT_PENDING_SEND_LIMIT) {
    echoes.delete(echoes.keys().next().value!)
  }
  return echoes
}

export function useMobileNativeChatRowKeys(
  rows: readonly NativeChatMessage[],
  messages: readonly NativeChatMessage[],
  scope: string,
  presentation?: MobileNativeChatRunPresentation,
  landedEchoes?: ReadonlyMap<string, string>
): MobileNativeChatRowKeys & {
  runOwners: ReadonlyMap<string, string>
  runPlacements: ReadonlyMap<string, string>
} {
  // Commit snapshots only: discarded React renders must not become the next baseline. Kept per chat, so a
  // return keeps the keys its disclosures and reading place were saved under.
  const committed = useRef(
    new Map<
      string,
      Assigned &
        MobileNativeChatRunHistory & {
          scope: string
          echoes?: ReadonlyMap<string, string>
          displayed: Assigned & { distinct: boolean }
          serial: number
          runPlacements: ReadonlyMap<string, string>
        }
    >()
  )
  const assigned = useMemo(() => {
    const previous = committed.current.get(scope) ?? null
    const sourceOf = prepareMobileNativeChatRowSources(messages)
    const prepareSources = deferRowSources(rows, sourceOf)
    const physical = assignMobileNativeChatRowKeys(
      previous,
      rows,
      messages,
      undefined,
      undefined,
      prepareSources
    )
    const runs = presentation
      ? updateMobileNativeChatRunDescriptors(previous, presentation, messages, sourceOf)
      : []
    const heads = runs.map((run) => run.row)
    let serial = previous?.serial ?? 0
    const repeated =
      previous?.displayed.distinct === true &&
      previous.runs.length === runs.length &&
      runs.every((run, index) => sameMobileNativeChatRun(run, previous.runs[index]!))
    const displayed = repeated
      ? { ...previous.displayed, rows: heads, messages }
      : {
          rows: heads,
          messages,
          distinct: distinctMobileNativeChatRunIdentities(runs),
          ...assignMobileNativeChatRowKeys(
            previous?.displayed ?? null,
            heads,
            messages,
            () => `display-run:${serial++}`,
            undefined,
            () => runs.map((run) => run.sources)
          )
        }
    const runPlacements = repeated
      ? previous.runPlacements
      : new Map(Array.from(displayed.keyById, ([row, owner]) => [owner, row]))
    return {
      scope,
      rows,
      messages,
      prepareSources,
      ...physical,
      echoes: confirmedEchoKeys(previous?.echoes, landedEchoes, physical, messages),
      displayed,
      serial,
      runPlacements,
      presentation,
      runs
    }
  }, [rows, messages, scope, presentation, landedEchoes])
  useLayoutEffect(() => {
    setBoundedScopeCacheEntry(committed.current, assigned.scope, assigned, MAX_CACHED_TRANSCRIPTS)
  }, [assigned])
  return useMemo(() => {
    let idByKey: Map<string, string> | undefined
    return {
      runOwners: assigned.displayed.keyById,
      runPlacements: assigned.runPlacements,
      scope: assigned.scope,
      messages: assigned.messages,
      keyOf: (message: NativeChatMessage) => assigned.keyById.get(message.id) ?? message.id,
      current: (key: string) =>
        assigned.echoes?.get(key) ?? (assigned.moved.has(key) ? assigned.moved.get(key) : key),
      placement: (key: string) =>
        (idByKey ??= new Map(Array.from(assigned.keyById, ([id, k]) => [k, id]))).get(key) ?? key
    }
  }, [assigned])
}
