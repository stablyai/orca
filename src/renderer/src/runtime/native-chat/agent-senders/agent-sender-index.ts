import type { AppState } from '@/store/types'
import type { AgentSenderAssociation } from '../../../../../shared/orchestration/mailbox/agent-sender-associations'
import { structuredAgentSessionOwnerInputs } from '../session-ownership/structured-agent-session-owner'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import {
  agentSenderAliasParts,
  assembleAgentSenderAliases,
  type AgentSenderAliasState
} from './agent-sender-alias-projection'
import { merge, type HostPart } from './agent-sender-host-part'
import {
  pruneLatestHostParts,
  resolveHostPart,
  type PaneAliases
} from './agent-sender-whole-host-diff'

/** `paneKey` is this window's name for the pane; `hostPaneKey` is the name its host gave it. */
export type LocatedAgentSender = AgentSenderAssociation & {
  host: string
  hostPaneKey: string
  tab?: Tab
}
const key = (host: string, address: string) => JSON.stringify([host, address])
type Aliases = ReturnType<typeof assembleAgentSenderAliases>
type Located = LocatedAgentSender | null
type SenderIndex = {
  parts: ReadonlyMap<string, HostPart>
  chatTabs: Aliases['chatTabs']
  results: Map<string, Located | undefined>
  /** Whether another host claims a pane, by pane and claiming host. */
  rivals: Map<string, boolean>
}

const IDENTITY_PANE_ALIASES: PaneAliases = Object.freeze({ windowPane: () => undefined })
const EMPTY: AppState['agentSenderPublicationsByHost'] = Object.freeze({})
let aliasCache:
  | { inputs: unknown[]; parts: readonly unknown[]; aliases: Aliases; paneAliases: PaneAliases }
  | undefined
const hostPartMaps = new WeakMap<
  object,
  { paneAliases: PaneAliases; parts: ReadonlyMap<string, HostPart> }
>()
const indexes = new WeakMap<object, { aliases: Aliases; index: SenderIndex }>()
let joins = 0

type AgentSenderIndexState = AgentSenderAliasState & Pick<AppState, 'agentSenderPublicationsByHost'>

function senderAliases(state: AgentSenderAliasState): {
  aliases: Aliases
  paneAliases: PaneAliases
} {
  const inputs = [
    state.unifiedTabsByWorktree,
    state.tabsByWorktree,
    ...structuredAgentSessionOwnerInputs(state)
  ]
  if (aliasCache?.inputs.every((input, i) => input === inputs[i])) {
    return aliasCache
  }
  const parts = agentSenderAliasParts(state)
  if (
    aliasCache?.parts.length === parts.length &&
    aliasCache.parts.every((part, i) => part === parts[i])
  ) {
    aliasCache.inputs = inputs
    return aliasCache
  }
  const aliases = assembleAgentSenderAliases(parts)
  // Chat alias entries map `hostPane -> hostPane` (identity); only mirrored terminal tabs rewrite panes.
  const hasTerminalMirrors = parts.some((p) => p.chats.length === 0 && p.visible.length > 0)
  const paneAliases: PaneAliases = hasTerminalMirrors ? aliases : IDENTITY_PANE_ALIASES
  aliasCache = { inputs, parts, aliases, paneAliases }
  return aliasCache
}

function senderIndex(state: AgentSenderIndexState): SenderIndex {
  const { aliases, paneAliases } = senderAliases(state)
  const source = state.agentSenderPublicationsByHost ?? EMPTY
  const cached = indexes.get(source)
  if (cached?.aliases === aliases) {
    return cached.index
  }
  const cachedParts = hostPartMaps.get(source)
  let parts: ReadonlyMap<string, HostPart>
  if (cachedParts?.paneAliases === paneAliases) {
    parts = cachedParts.parts
  } else {
    const onJoin = () => joins++
    parts = new Map(
      Object.entries(source).map(([host, scopes]) => [
        host,
        resolveHostPart(host, scopes, paneAliases, onJoin)
      ])
    )
    pruneLatestHostParts(parts)
    hostPartMaps.set(source, { paneAliases, parts })
  }
  const index: SenderIndex = {
    parts,
    chatTabs: aliases.chatTabs,
    results: new Map(),
    rivals: new Map()
  }
  indexes.set(source, { aliases, index })
  return index
}

/** A host's claim for an identity: its own rows, then every row a peer runs for its principals. */
function claim(index: SenderIndex, host: string, identity: string): Located | undefined {
  const part = index.parts.get(host)
  let value = part?.identities.get(identity)
  for (const principal of part?.principals.keys() ?? []) {
    for (const executing of index.parts.values()) {
      value = merge(value, executing.attachments.get(principal)?.get(identity))
    }
  }
  return value
}

/** Two hosts claiming one pane make each claim ambiguous; a host never rivals its own claims. */
function contested(index: SenderIndex, location: LocatedAgentSender): boolean {
  const pane = key(location.worktreeId, location.paneKey)
  const id = key(pane, location.host)
  let rival = index.rivals.get(id)
  if (rival === undefined) {
    rival = rivalClaim(index, pane, location.host)
    index.rivals.set(id, rival)
  }
  return rival
}

function rivalClaim(index: SenderIndex, pane: string, claimant: string): boolean {
  for (const [host, part] of index.parts) {
    if (host === claimant) {
      continue
    }
    for (const identity of part.panes.get(pane) ?? []) {
      if (claim(index, host, identity)) {
        return true
      }
    }
    for (const [principal, identity] of part.attachedPanes.get(pane) ?? []) {
      for (const [home, homePart] of index.parts) {
        if (homePart.principals.has(principal) && claim(index, home, identity)) {
          return true
        }
      }
    }
  }
  return false
}

function lookup(index: SenderIndex, host: string, identity: string): Located | undefined {
  const id = key(host, identity)
  if (!index.results.has(id)) {
    const value = claim(index, host, identity)
    let resolved: Located | undefined
    if (!value) {
      resolved = value
    } else if (contested(index, value)) {
      resolved = null
    } else {
      const tab = index.chatTabs.get(key(value.host, value.paneKey))
      resolved = tab === undefined ? value : { ...value, tab }
    }
    index.results.set(id, resolved)
  }
  return index.results.get(id)
}

const SENDER_CHANNEL = 'sender\0'
let reads: Set<string> | undefined
/** Runs `read`, returning the sender channels its resolutions read: what to subscribe to. */
export function readingAgentSenders<T>(read: () => T): [T, ReadonlySet<string>] {
  const outer = reads
  reads = new Set()
  const inner = reads
  try {
    return [read(), inner]
  } finally {
    reads = outer
    for (const channel of inner) {
      outer?.add(channel)
    }
  }
}

function sameLocation(a: Located | undefined, b: Located | undefined): boolean {
  return (
    a === b ||
    Boolean(
      a &&
      b &&
      a.tab === b.tab &&
      a.host === b.host &&
      a.hostPaneKey === b.hostPaneKey &&
      a.identity === b.identity &&
      a.paneKey === b.paneKey &&
      a.worktreeId === b.worktreeId &&
      a.sessionId === b.sessionId &&
      a.dispatchActor === b.dispatchActor
    )
  )
}

/** Hosts starting or stopping publication move every sender on them; that is not keyed. */
export function samePublishingHosts(
  a: Pick<AppState, 'agentSenderPublicationsByHost'>,
  b: Pick<AppState, 'agentSenderPublicationsByHost'>
): boolean {
  const before = a.agentSenderPublicationsByHost ?? EMPTY
  const after = b.agentSenderPublicationsByHost ?? EMPTY
  const hosts = Object.keys(before)
  return (
    hosts.length === Object.keys(after).length && hosts.every((host) => Object.hasOwn(after, host))
  )
}

/** Subscribed sender channels whose answer moved between two states sharing tabs and owners. */
export function movedAgentSenderChannels(
  previous: AgentSenderIndexState,
  state: AgentSenderIndexState,
  channels: Iterable<string>
): string[] {
  let pair: [SenderIndex, SenderIndex] | undefined
  const moved: string[] = []
  for (const channel of channels) {
    if (channel.startsWith(SENDER_CHANNEL)) {
      const [before, after] = (pair ??= [senderIndex(previous), senderIndex(state)])
      const [host, identity]: [string, string] = JSON.parse(channel.slice(SENDER_CHANNEL.length))
      if (!sameLocation(lookup(before, host, identity), lookup(after, host, identity))) {
        moved.push(channel)
      }
    }
  }
  return moved
}

/** The host's answer for one identity; null when two rows or hosts claim it. Read in
 *  `readingAgentSenders`, the identity's channel becomes a dependency. */
export function readAgentSender(
  state: AppState,
  host: string,
  identity: string
): LocatedAgentSender | null | undefined {
  reads?.add(SENDER_CHANNEL + key(host, identity))
  return lookup(senderIndex(state), host, identity)
}
