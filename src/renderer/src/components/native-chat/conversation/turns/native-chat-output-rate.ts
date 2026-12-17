import type { NativeChatTurnActivity } from '../../../../../../shared/native-chat/transcript/turns/native-chat-turn-activity'
import { useLayoutEffect, useMemo } from 'react'
import type { NativeChatTurnRows } from '../slots/use-native-chat-turn-membership'

type Sample = { at: number; tokens: number }

// Only the new suffix, bounded even on a transcript replacement. Ignore the initial snapshot.
export function createOutputRate() {
  let length: number | undefined
  let samples: Sample[] = []
  let last = 0
  let tokens = 0
  return {
    sampleCount(count: number, now: number) {
      if (now <= last) {
        return
      }
      if (!samples.length || now - last > 1500 || count < tokens || count - tokens > 4096) {
        samples = []
      }
      samples.push({ at: now, tokens: count })
      while (now - samples[0]!.at > 4000) {
        samples.shift()
      }
      tokens = count
      last = now
    },
    sampleText(text: string, now: number) {
      const from = length
      length = text.length
      if (from === length) {
        return
      }
      if (
        from === undefined ||
        from > length ||
        length - from > 4096 ||
        now - last > 1500 ||
        now < last
      ) {
        tokens = 0
        samples = [{ at: now, tokens }]
      } else {
        // Roughly four ASCII characters per token, one per CJK character.
        for (const char of text.slice(from)) {
          tokens += /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(
            char
          )
            ? 1
            : 0.25
        }
        if (now - samples.at(-1)!.at >= 200) {
          samples.push({ at: now, tokens })
        }
        while (now - samples[0]!.at > 4000) {
          samples.shift()
        }
      }
      last = now
    },
    read(now: number) {
      const start = samples[0]
      if (
        !start ||
        now - last > 1500 ||
        now < last ||
        last - start.at < 1200 ||
        tokens - start.tokens < 16
      ) {
        return null
      }
      return Math.round(((tokens - start.tokens) * 1000) / (last - start.at))
    }
  }
}

export function useLiveOutputRate(
  transcript: string,
  { messages, turnKeys, liveTurnKey: turn }: NativeChatTurnRows,
  enabled: boolean,
  sample?: NativeChatTurnActivity['outputSample']
) {
  let index = messages.length - 1
  while (index >= 0 && (messages[index]?.queued || messages[index]?.pendingSend === 'queued')) {
    index--
  }
  const row = enabled && turn && turnKeys[index] === turn ? messages[index] : undefined
  const block = row?.role === 'assistant' ? row.blocks.at(-1) : undefined
  const text = block?.type === 'text' ? block.text : undefined
  const key =
    enabled && turn && sample
      ? JSON.stringify([transcript, turn, sample.attempt])
      : text !== undefined && turn
        ? JSON.stringify([transcript, turn, row?.id, row?.blocks.length])
        : null
  const rate = useMemo(() => (key ? createOutputRate() : null), [key])
  useLayoutEffect(() => {
    if (sample) {
      rate?.sampleCount(sample.count, sample.at)
    } else if (text !== undefined) {
      rate?.sampleText(text, Date.now())
    }
  }, [rate, text, sample])
  return rate?.read
}
