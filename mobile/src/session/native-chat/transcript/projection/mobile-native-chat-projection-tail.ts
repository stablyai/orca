import type { AgentType } from '../../../../../../src/shared/agent-status/contracts/agent-status-types'
import { noteRevisedInPlace } from '../../../../../../src/shared/agent-session/view/revised-in-place-lists'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { noteMobileNativeChatSetupRowsTail } from '../bot-cards/mobile-native-chat-setup-run'
import { isOrphanRowId } from '../../../../../../src/shared/native-chat/tools/native-chat-folded-tool-results'
import { subagentItemBlock } from '../../../../../../src/shared/native-chat/transcript/subagents/native-chat-subagent-items'
import {
  hasImagePromptMarker,
  imageSourcePathsFromMessage,
  normalizeImageTranscriptUnit
} from '../../../../../../src/shared/native-chat/transcript/images/native-chat-image-transcript-markers'
import type { MobileNativeChatProjection } from './mobile-native-chat-projection'
import {
  prepareMobileNativeChatSource,
  withMobileNativeChatHarness
} from './mobile-native-chat-projection-sources'
import {
  buildNativeChatFoldUnit,
  groupNativeChatFoldUnitMembers,
  type NativeChatFoldUnit as Unit
} from '../../../../../../src/shared/native-chat/transcript/folding/native-chat-fold-units'
import { finishMobileNativeChatMessages } from './mobile-native-chat-render-data'

// A tail harness row that is its own image unit and no roster member leaves every earlier unit as it was.
function staysInTail(harness: NativeChatMessage): boolean {
  return (
    imageSourcePathsFromMessage(harness).length === 0 &&
    !(harness.role === 'user' && hasImagePromptMarker(harness))
  )
}

function rowStaysInTail(row: NativeChatMessage): boolean {
  return subagentItemBlock(row) === null && !isOrphanRowId(row.id)
}

/** Streaming replaces the last message or appends one: re-project only the last unit or two, or null for a full pass. */
export function projectMobileNativeChatTail(
  input: readonly NativeChatMessage[],
  agent: AgentType,
  previous: MobileNativeChatProjection
): MobileNativeChatProjection | null {
  const candidate = input.at(-1)
  const kept = input.length - 1
  if (!candidate || (kept !== previous.input.length && kept !== previous.input.length - 1)) {
    return null
  }
  const replaced = previous.input[kept]
  if (replaced && replaced.id !== candidate.id) {
    return null
  }
  for (let index = 0; index < kept; index += 1) {
    if (
      input[index] !== previous.input[index] ||
      (!replaced && input[index]!.id === candidate.id) ||
      previous.sources[index]!.parentId === candidate.id
    ) {
      return null
    }
  }
  const before = previous.sources[kept]
  const prepared = prepareMobileNativeChatSource(candidate, agent, before)
  const source = withMobileNativeChatHarness(
    prepared,
    (id) => (id === candidate.id ? prepared : previous.sources.find((item) => item.raw.id === id)),
    agent,
    before
  )
  const oldImage = before?.harness && previous.images.at(-1)
  if (
    oldImage &&
    (oldImage.sources.length !== 1 ||
      oldImage.sources[0] !== before.harness ||
      !staysInTail(before.harness))
  ) {
    return null
  }
  const harness = source.harness
  if (harness && !staysInTail(harness)) {
    return null
  }
  const image =
    harness && oldImage?.sources[0] === harness
      ? oldImage
      : harness && { sources: [harness], rows: normalizeImageTranscriptUnit([harness]) }
  const oldRows = oldImage?.rows ?? []
  const newRows = image?.rows ?? []
  if (
    oldRows.length > 1 ||
    newRows.length > 1 ||
    !oldRows.every(rowStaysInTail) ||
    !newRows.every(rowStaysInTail)
  ) {
    return null
  }
  // Units start where the scan starts a group, so re-scan from the last head (one earlier if the replaced row was it).
  const headReplaced = oldRows.length > 0 && previous.units.at(-1)?.sources[0] === oldRows[0]
  const from = Math.max(0, previous.units.length - (headReplaced ? 2 : 1))
  const dropped = previous.units.slice(from)
  const rescan = dropped.flatMap((unit) => unit.sources)
  if (oldRows.length > 0 && rescan.pop() !== oldRows[0]) {
    return null
  }
  rescan.push(...newRows)
  // A tool substitution checks the old row too. A replaced row no longer belongs to this fold.
  const removed = oldRows[0] !== newRows[0] ? oldRows[0] : undefined
  const kinds = {
    get: (row: NativeChatMessage) => (row === removed ? undefined : previous.kindOf(row, 'stream'))
  }
  // Orphan names depend on every earlier id, so a re-projected unit with orphans takes the full pass.
  const rebuilt: Unit[] = []
  for (const members of groupNativeChatFoldUnitMembers(rescan, kinds)) {
    const held = previous.units.findLast((unit) => unit.sources[0]!.id === members[0]!.id)
    const unit = buildNativeChatFoldUnit(
      members,
      NO_IDS,
      kinds,
      held,
      finishMobileNativeChatMessages
    )
    if (unit !== held && unit.orphans.length > 0) {
      return null
    }
    rebuilt.push(unit)
  }
  const unchanged =
    rebuilt.length === dropped.length && rebuilt.every((unit, index) => unit === dropped[index])
  const keptRows = previous.rows.length - dropped.reduce((sum, unit) => sum + unit.rows.length, 0)
  const rows = unchanged
    ? previous.rows
    : replaceTail(
        previous.rows,
        keptRows,
        rebuilt.flatMap((unit) => unit.rows)
      )
  if (rows !== previous.rows) {
    noteMobileNativeChatSetupRowsTail(rows, previous.rows, keptRows)
    if (rows.length === previous.rows.length) {
      const at: number[] = []
      for (let index = keptRows; index < rows.length; index++) {
        if (rows[index] !== previous.rows[index]) {
          at.push(index)
        }
      }
      noteRevisedInPlace(rows, previous.rows, at)
    }
  }
  return {
    input,
    agent,
    sources: replaceTail(previous.sources, kept, [source]),
    images: replaceTail(
      previous.images,
      previous.images.length - (oldImage ? 1 : 0),
      image ? [image] : []
    ),
    kindOf: previous.kindOf,
    units: replaceTail(previous.units, from, rebuilt),
    rows
  }
}

// Size the dense result up front so appending rows doesn't grow a second copy of the prefix.
function replaceTail<T>(previous: readonly T[], from: number, tail: readonly T[]): T[] {
  const end = from + tail.length
  const next =
    end > previous.length
      ? previous.concat(tail.slice(previous.length - from))
      : previous.slice(0, end)
  for (let index = 0; index < tail.length; index += 1) {
    next[from + index] = tail[index]!
  }
  return next
}

const NO_IDS: ReadonlySet<string> = new Set()
