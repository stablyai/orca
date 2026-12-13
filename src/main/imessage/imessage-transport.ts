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
}
export type Command =
  | { kind: 'open'; setup?: Setup }
  | { kind: 'scan'; generation: string; signature: string }
  | { kind: 'ack'; generation: string; key: string }
  | { kind: 'reply'; generation: string; reply: Reply }
  | { kind: 'pause'; generation: string; automatic: boolean; interrupted?: boolean }
  | { kind: 'resume'; generation: string }
  | { kind: 'disconnect'; generation: string }

export type Result = {
  evidence?: Evidence
  binding?: Binding
  rows?: SelfRow[]
  outcome?: Awaited<ReturnType<typeof attemptReply>>
  error?: 'busy' | 'paused' | 'unavailable' | 'locked'
}
export type Transport = (command: Command) => Promise<Result>
