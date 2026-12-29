import pinyin from 'tiny-pinyin'
import type {
  NativeChatMentionHit,
  RankableMember
} from '#shared/native-chat/input/native-chat-room-mentions'

type Reading = { start: number; spelling: string; ends: number[] }
const readings = new WeakMap<RankableMember, { name: string; runs: Reading[] }>()

export function matchBotPinyin(member: RankableMember, query: string): NativeChatMentionHit | null {
  if (!/^[a-z]+$/.test(query) || !/[\u4e00-\u9fff]/u.test(member.name) || !pinyin.isSupported()) {
    return null
  }
  let cached = readings.get(member)
  if (cached?.name !== member.name) {
    const runs = Array.from(member.name.matchAll(/[\u4e00-\u9fff]+/gu), (match) => {
      let spelling = ''
      const ends = pinyin.parse(match[0]).map(({ target }) => {
        spelling += target.toLowerCase()
        return spelling.length
      })
      return { start: match.index, spelling, ends }
    })
    cached = { name: member.name, runs }
    readings.set(member, cached)
  }
  for (const { start, spelling, ends } of cached.runs) {
    if (spelling.startsWith(query)) {
      return { start, length: ends.findIndex((end) => end >= query.length) + 1 }
    }
  }
  return null
}
