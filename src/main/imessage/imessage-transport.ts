import type { Positions } from './imessage-diagnostics'
import type { SelfChat } from './imessage-state'
import type { SelfRow } from './chat-db-reader'
import type { Reply, attemptReply } from './selfchat-engine'

export type Setup = SelfChat & { botId: string }
export type Binding = {
  generation: string
  botId: string
  owner: string
  dedicated: boolean
  address: string
  accountId: string
  deliveryUnknown: boolean
  pause: 'access' | 'manual' | null
}
export type Claim = { file: string; baseline: number; issued: number; code: string }
export type Probe = { kind: 'probe'; target?: Setup; claim?: Claim }
export type Evidence = {
  file: string
  high: number
  chatGuid?: string
  attempts?: number
  matched?: boolean
  invalidated?: boolean
}
export type Command =
  | { kind: 'open'; setup?: Setup }
  | { kind: 'scan'; generation: string; signature: string; destinations?: string[] }
  | { kind: 'ack'; generation: string; keys: string[] }
  | { kind: 'bindStop'; generation: string; key: string; sessionId: string; turnId: number | null }
  | { kind: 'ackThroughStop'; generation: string; key: string }
  | { kind: 'reply'; generation: string; reply: Reply; destinations?: string[] }
  | { kind: 'pause'; generation: string; automatic: boolean }
  | { kind: 'resume'; generation: string; destinations?: string[] }
  | { kind: 'positions'; generation: string }
  | { kind: 'disconnect'; generation: string }

export type Result = {
  positions?: Positions
  evidence?: Evidence
  binding?: Binding
  rows?: SelfRow[]
  stopMatches?: boolean
  outcome?: Awaited<ReturnType<typeof attemptReply>>
  error?: 'busy' | 'paused' | 'unavailable' | 'locked'
}
export type Transport = (command: Command) => Promise<Result>
