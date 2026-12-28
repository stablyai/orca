import type { AgentType } from '../../../../../../src/shared/agent-status/contracts/agent-status-types'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import {
  nativeChatToolFoldKind,
  type NativeChatToolFoldKind
} from '../../../../../../src/shared/native-chat/tools/native-chat-tool-fold'
import { withoutRecordedCodexScripts } from '../../../../../../src/shared/native-chat/tools/native-chat-codex-script-rows'
import { foldSubagentItems } from '../../../../../../src/shared/native-chat/transcript/subagents/native-chat-subagent-items'
import {
  nativeChatImageTranscriptUnits,
  normalizeImageTranscriptUnit
} from '../../../../../../src/shared/native-chat/transcript/images/native-chat-image-transcript-markers'
import {
  finishMobileNativeChatMessages,
  foldMobileNativeChatMessages
} from './mobile-native-chat-render-data'
import {
  prepareMobileNativeChatSources,
  type MobileNativeChatProjectionSource
} from './mobile-native-chat-projection-sources'
import { projectMobileNativeChatTail } from './mobile-native-chat-projection-tail'
import {
  buildNativeChatFoldUnits,
  type NativeChatFoldUnit as Unit
} from '../../../../../../src/shared/native-chat/transcript/folding/native-chat-fold-units'

type ImageUnit = { sources: readonly NativeChatMessage[]; rows: NativeChatMessage[] }
export type MobileNativeChatProjection = {
  input: readonly NativeChatMessage[]
  /** `input` without the Codex scripts whose commands have their own rows; `sources` match it. */
  recorded: readonly NativeChatMessage[]
  agent: AgentType
  sources: readonly MobileNativeChatProjectionSource[]
  images: readonly ImageUnit[]
  kindOf: (message: NativeChatMessage, mode: 'stream' | 'rebuild') => NativeChatToolFoldKind
  units: readonly Unit[]
  rows: NativeChatMessage[]
}

/** Each full projection owns a weak cache for later edits to its tail. */
export function projectMobileNativeChatMessages(
  input: readonly NativeChatMessage[],
  agent: AgentType,
  previous?: MobileNativeChatProjection
): MobileNativeChatProjection {
  if (
    previous &&
    (previous.agent !== agent || previous.sources.length !== previous.recorded.length)
  ) {
    previous = undefined
  }
  const recorded = withoutRecordedCodexScripts(input, agent)
  const tail = previous && projectMobileNativeChatTail(recorded, agent, previous)
  if (tail) {
    return { ...tail, input }
  }
  const positions = new Map<string, number>()
  recorded.forEach((row, index) => positions.set(row.id, index))
  if (positions.size !== recorded.length) {
    return {
      input,
      recorded,
      agent,
      sources: [],
      images: [],
      kindOf: nativeChatToolFoldKind,
      units: [],
      rows: foldMobileNativeChatMessages(input, agent)
    }
  }
  const prior: (MobileNativeChatProjectionSource | undefined)[] = []
  if (previous) {
    // Surviving rows must still be in order for their old fold units to be reusable.
    let last = -1
    for (const source of previous.sources) {
      const index = positions.get(source.raw.id)
      if (index === undefined) {
        continue
      }
      if (index < last) {
        previous = undefined
        break
      }
      prior[index] = source
      last = index
    }
  }
  const sources = prepareMobileNativeChatSources(recorded, agent, positions, previous && prior)
  const harness = sources.flatMap((source) => source.harness ?? [])
  const oldImages = new Map(previous?.images.map((unit) => [unit.sources[0]!, unit]))
  const images = nativeChatImageTranscriptUnits(harness).map((members) => {
    const held = oldImages.get(members[0]!)
    return held &&
      held.sources.length === members.length &&
      held.sources.every((source, index) => source === members[index])
      ? held
      : { sources: members, rows: normalizeImageTranscriptUnit(members) }
  })
  const grouped = foldSubagentItems(images.flatMap((unit) => unit.rows))
  const kinds = new WeakMap<NativeChatMessage, NativeChatToolFoldKind>()
  for (const source of grouped) {
    kinds.set(source, previous?.kindOf(source, 'rebuild') ?? nativeChatToolFoldKind(source))
  }
  const units = buildNativeChatFoldUnits(
    grouped,
    kinds,
    new Map(previous?.units.map((unit) => [unit.sources[0]!.id, unit])),
    finishMobileNativeChatMessages
  )
  const unchanged =
    previous &&
    units.length === previous.units.length &&
    units.every((unit, index) => unit === previous!.units[index])
  return {
    input,
    recorded,
    agent,
    sources,
    images,
    kindOf: cachedToolKind(kinds),
    units,
    rows: previous && unchanged ? previous.rows : units.flatMap((unit) => unit.rows)
  }
}

function cachedToolKind(
  kinds: WeakMap<NativeChatMessage, NativeChatToolFoldKind>
): MobileNativeChatProjection['kindOf'] {
  return (message, mode) => {
    const known = kinds.get(message)
    if (known !== undefined) {
      return known
    }
    const kind = nativeChatToolFoldKind(message)
    // A rebuild already stores its misses in the new cache.
    if (mode === 'stream') {
      kinds.set(message, kind)
    }
    return kind
  }
}
