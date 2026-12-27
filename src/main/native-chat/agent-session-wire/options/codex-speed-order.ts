import { BoundedMap } from '#shared/collections/bounded-map'
import {
  codexSpeedPick,
  type NativeChatSessionOptionSettingsMutation as OptionMutation
} from '#shared/native-chat/input/native-chat-session-options'

const orders = new WeakMap<object, BoundedMap<string, number>>()

// Only recent picks by the same writer for this destination are ordered within a host process.
export function codexSpeedOrder(owner: object, mutation: OptionMutation, botId = '') {
  const pick = mutation.type === 'apply-picks' && mutation.explicitSpeed && codexSpeedPick(mutation)
  if (!pick || !mutation.speedOrder) {
    return undefined
  }
  const { writer, sequence } = mutation.speedOrder
  const key = `${writer}:${botId}`
  let saved = orders.get(owner)
  if (!saved) {
    saved = new BoundedMap<string, number>({ maxEntries: 128 })
    orders.set(owner, saved)
  }
  const stale = () => (saved.peek(key) ?? 0) >= sequence
  return {
    pick,
    stale,
    remember() {
      if (!stale()) {
        saved.set(key, sequence)
      }
    }
  }
}
