// Why a side module: structured-agent-launch-composition sits at its max-lines cap, and only it reads these.

import { resolveNativeChatA2uiSkillLocation } from '../../../native-chat/conversation-files/native-chat-a2ui-skill-location'
import type { NativeChatSkillRoot } from '../../../native-chat/native-chat-skill-roots'

/** The host's a2ui gate, read when a chat starts; absent when no host wires it. */
type A2uiGate = { isEnabled: () => boolean }

/** Composition's sources and basis fields for a2ui, out of the file whole because of its cap. */
export type A2uiSources = { nativeChatA2ui?: A2uiGate }
export type A2uiBasis = { a2ui: () => Promise<NativeChatSkillRoot | null> }

/** The first call's arguments decide; composition's cap pushed it out with the a2ui slice. */
export function once<A extends unknown[], T>(read: (...args: A) => T): (...args: A) => T {
  let result: { value: T } | null = null
  return (...args) => (result ??= { value: read(...args) }).value
}

/** The launch's a2ui skill: null when the gate is absent (a test runtime) or off, or the install lacks it. */
export function a2uiSkill(gate: A2uiGate | undefined): Promise<NativeChatSkillRoot | null> {
  return gate && gate.isEnabled() !== false
    ? resolveNativeChatA2uiSkillLocation()
    : Promise.resolve(null)
}
