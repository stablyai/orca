// Shared types for the WeCom LocalChatActions adapter.
import type { ConnectorActionResponse } from '#shared/connector-action-contract'
import type { WeComBotCredential } from './wecom-credential-store'
import type { WeComHostApi } from './wecom-host-api'
import type { WeComMarkdownPostResult } from './wecom-host-queries'

export type SeenGroupRef = { ref: string; label: string; lastSeenAt: number }
export type WeComActionHost = WeComHostApi & {
  postMarkdown?: (externalId: string, text: string) => Promise<boolean>
  postMarkdownResult?: (externalId: string, text: string) => Promise<WeComMarkdownPostResult>
  listSeenGroupRefs?: (botWid: string) => SeenGroupRef[]
}

export type Dest = {
  botWid: string
  chatId: string
  kind: 'dm' | 'group'
  ref: string
  externalId: string
  label: string
  isOwner: boolean
  lastSeenAt: number
}

export type Link = {
  botWid: string
  cred: WeComBotCredential
  ownerUserId: string
  label: string
}

export type Failure = Extract<ConnectorActionResponse, { ok: false }>
