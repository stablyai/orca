import { useContext, useMemo, useState } from 'react'
import { noteMobileNativeChatSetupRowsTail } from '../bot-cards/mobile-native-chat-setup-run'
import { MobileNativeChatDeliveryContext } from '../notices/mobile-native-chat-delivery'
import {
  buildMobileNativeChatTransientData,
  type MobileNativeChatPendingItem
} from './mobile-native-chat-render-data'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { orderNativeChatDisplayMessages } from '#shared/native-chat/transcript/messages/native-chat-message-order'
import {
  noteRevisedInPlace,
  revisedInPlace
} from '#shared/agent-session/view/revised-in-place-lists'
import {
  noteStreamedTextProjection,
  projectionBesideStreamedText
} from '#shared/agent-session/view/structured-agent-session-streamed-text-rows'
import { mobileNativeChatRowTail } from './mobile-native-chat-row-tail'

/** Propagate structural text-only tail revisions so turn keys and restart join hold across streamed edits. */
export function linkMobileStreamedTail(messages: readonly NativeChatMessage[]): void {
  const tail = mobileNativeChatRowTail(messages)
  const from = tail?.scope === 'all' ? tail.from.deref() : undefined
  if (
    !from ||
    from.length !== messages.length ||
    tail!.kept >= messages.length ||
    (revisedInPlace(messages) && projectionBesideStreamedText(messages) !== messages)
  ) {
    return
  }
  const at: number[] = []
  for (let i = tail!.kept; i < messages.length; i += 1) {
    const a = from[i]!
    const b = messages[i]!
    if (a === b) {
      continue
    }
    const textOnly =
      a.id === b.id &&
      a.role === b.role &&
      (b.role === 'assistant' || b.role === 'reasoning') &&
      a.turnItemId === b.turnItemId &&
      a.unsent === b.unsent &&
      a.state === b.state &&
      a.blocks.length === b.blocks.length &&
      a.blocks.every(
        (x, j) =>
          x === b.blocks[j] ||
          (x.type === 'text' &&
            b.blocks[j]?.type === 'text' &&
            x.presentation === b.blocks[j].presentation &&
            x.tone === b.blocks[j].tone &&
            x.orcaStop === b.blocks[j].orcaStop &&
            x.failure === b.blocks[j].failure)
      )
    if (!textOnly) {
      return
    }
    at.push(i)
  }
  if (at.length > 0) {
    noteRevisedInPlace(messages, from, at)
    noteStreamedTextProjection(messages, from)
  }
}

type Input = Parameters<typeof buildMobileNativeChatTransientData>[0]
type Preview = { urls: readonly string[]; row: NativeChatMessage }
type Pending = { input: MobileNativeChatPendingItem; row: NativeChatMessage }
type MobileNativeChatTransientProjection = {
  input: Input
  previews: ReadonlyMap<NativeChatMessage, Preview>
  pending: ReadonlyMap<string, Pending>
  stream: NativeChatMessage | undefined
  data: NativeChatMessage[]
}

function sameUrls(
  left: readonly string[] | undefined,
  right: readonly string[] | undefined
): boolean {
  return (
    left === right ||
    (!!left &&
      !!right &&
      left.length === right.length &&
      left.every((url, index) => url === right[index]))
  )
}

export function projectMobileNativeChatTransientData(
  input: Input,
  before?: MobileNativeChatTransientProjection
): MobileNativeChatTransientProjection {
  const previews = new Map<NativeChatMessage, Preview>()
  let folded = input.folded
  const urlsById = input.imagePreviewsByMessageId
  for (let index = 0; urlsById && index < input.folded.length; index += 1) {
    const source = input.folded[index]!
    const urls = source.role === 'user' && urlsById[source.id]
    if (!urls || !urls.length) {
      continue
    }
    const held = before?.previews.get(source)
    const preview =
      held && sameUrls(held.urls, urls)
        ? held
        : {
            urls,
            row: buildMobileNativeChatTransientData({
              ...input,
              folded: [source],
              streaming: null,
              pending: []
            }).folded[0]!
          }
    previews.set(source, preview)
    if (folded === input.folded) {
      folded = input.folded.slice()
    }
    folded[index] = preview.row
  }
  const pending = new Map<string, Pending>()
  const transient = input.pending.map((item) => {
    const held = before?.pending.get(item.id)
    const old = held?.input
    const entry =
      held &&
      old &&
      old.text === item.text &&
      old.sentAt === item.sentAt &&
      old.pendingSend === item.pendingSend &&
      old.resend === item.resend &&
      sameUrls(old.images, item.images)
        ? held
        : {
            input: item,
            row: buildMobileNativeChatTransientData({
              folded: [],
              streaming: null,
              pending: [item]
            }).data[0]!
          }
    pending.set(item.id, entry)
    return entry.row
  })
  const stream = input.streaming
    ? before?.input.streaming === input.streaming
      ? before.stream
      : buildMobileNativeChatTransientData({ folded: [], streaming: input.streaming, pending: [] })
          .data[0]
    : undefined
  const data =
    stream || transient.length
      ? folded.concat(orderNativeChatDisplayMessages(stream ? [stream, ...transient] : transient))
      : folded
  const result =
    before &&
    data.length === before.data.length &&
    data.every((row, index) => row === before.data[index])
      ? before.data
      : data
  if (result !== before?.data && result !== input.folded) {
    // Preview wrapping only replaces user rows, so system Google setup cards match input.folded.
    noteMobileNativeChatSetupRowsTail(result, input.folded, input.folded.length)
    const at =
      before &&
      result.length === before.data.length &&
      folded === input.folded &&
      folded === before.input.folded &&
      stream &&
      before.stream &&
      stream !== before.stream &&
      input.pending.length === before.input.pending.length
        ? result.indexOf(stream, folded.length)
        : -1
    if (
      at >= folded.length &&
      before!.data[at] === before!.stream &&
      result
        .slice(folded.length)
        .every((r, o) => folded.length + o === at || r === before!.data[folded.length + o])
    ) {
      noteRevisedInPlace(result, before!.data, [at])
      noteStreamedTextProjection(result, before!.data)
    }
  }
  return {
    input,
    previews,
    pending,
    stream,
    data: result
  }
}

export function useMobileNativeChatTransientData(shown: Input, scope: string): NativeChatMessage[] {
  // Held messages draw after the chat's own pending ones, until the host's row for each is read.
  const delivery = useContext(MobileNativeChatDeliveryContext)?.pending
  const pending = useMemo(() => {
    if (!delivery?.length) {
      return shown.pending
    }
    const recorded = new Set(shown.folded.map((row) => row.id))
    const held = delivery.filter((item) => !recorded.has(item.id))
    return held.length === 0 ? shown.pending : [...shown.pending, ...held]
  }, [shown.pending, shown.folded, delivery])
  const input = pending === shown.pending ? shown : { ...shown, pending }
  const [state, setState] = useState(() => ({
    scope,
    projection: projectMobileNativeChatTransientData(input)
  }))
  const previous = state.projection.input
  if (
    state.scope === scope &&
    input.folded === previous.folded &&
    input.streaming === previous.streaming &&
    input.pending === previous.pending &&
    input.imagePreviewsByMessageId === previous.imagePreviewsByMessageId
  ) {
    return state.projection.data
  }
  const projection = projectMobileNativeChatTransientData(
    input,
    state.scope === scope ? state.projection : undefined
  )
  setState({ scope, projection })
  return projection.data
}
