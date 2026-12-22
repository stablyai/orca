export type Permission = 'publish' | 'send' | 'receive'
export type PublicationInput = {
  localBotKey: string
  displayName: string
  description: string
  allowFrom: 'space' | string[]
}
export type Publication = PublicationInput & {
  publicationId: string
  deviceId: string
  generation: number
}
export type Envelope = {
  v: 1
  messageId: string
  rootChainId: string
  parentMessageId?: string
  conversationId: string
  replyTo?: string
  kind: 'question' | 'answer' | 'decline'
  sourcePublicationId: string
  targetPublicationId: string
  subject: string
  body: string
}
export type Receipt = {
  messageId: string
  spaceId: string
  sourceDeviceId: string
  serverSeq: number
  hop: number
  maxHops: number
  expiresAt: number
}
export type Status = 'queued' | 'acked' | 'expired' | 'chain_stopped' | 'answered' | 'declined'
export type Message = Envelope & Receipt
export type Limits = { maxHops: number; maxVisits: number }
