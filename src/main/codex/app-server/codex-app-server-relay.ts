import { createHash } from 'node:crypto'
import type { CodexHomeContext } from '../../../shared/bots/bot-codex-home-context'
import {
  launchRelayedProviderProcess,
  registerReattachableProviderRelayAgent,
  type ProviderRelayLaunch,
  type ProviderRelayWorkMarkers,
  type RelayedProviderProcess
} from '../../provider-relay/app-provider-relays'
import type { ProviderProcessLaunch } from '../../provider-process/provider-process-launch'
import { isJsonRpcAnswerAbove as isCodexAnswerAbove } from '../../provider-relay/relayed-json-rpc-lines'
import type { ProviderRelayKeepSpec } from '../../daemon/protocol/daemon-provider-relay-protocol'
import { mcpServerSetKey, type McpServerIdentity } from '../../mcp-servers/mcp-server-set-key'
import { settleRelayedReplay } from '../../provider-relay/relayed-provider-replay-settle'
import { createCodexRelayAckFloor } from './codex-relay-ack-floor'
import { CODEX_RELAY_ITEM_CONTINUATION } from './codex-relay-item-continuation'
import type { CodexAppServerConnection } from './codex-app-server-connection-types'
import type { RelayedProviderChild } from '../../provider-relay/relayed-provider-child'
import { CODEX_COMMAND_APPROVAL_METHOD } from '../structured/prompts/codex-prompt-registry'

/** The launch-note word for the key of the MCP servers the app-server launched with. */
const TOOLS_NOTE = 'tools='
/** Non-matching request method so adopted pre-fix daemons retain a note-only keep spec. */
const LAUNCH_NOTE_KEEP_ANCHOR = 'orca/launch-note'

/** Recorded with each Codex relay; this build reattaches it. */
export const CODEX_RELAY_AGENT = 'codex-app-server'
registerReattachableProviderRelayAgent(CODEX_RELAY_AGENT, { provider: 'codex' })

const THREAD = [
  ['params', 'threadId'],
  ['params', 'thread', 'id']
]
const COMMAND = { path: ['params', 'item', 'type'], is: 'commandExecution' }
/** A stdin write to a running command is not a process of its own (as the background tracker reads it). */
const NOT_INTERACTION = {
  path: ['params', 'item', 'source'],
  is: 'unifiedExecInteraction',
  not: true as const
}
const RUNNING = { path: ['params', 'item', 'status'], is: 'inProgress' }

/**
 * What the open app's idle stop counts for Codex: any thread's running turn (the chat's own and its
 * subagents') and every command process from its start until it completes, also after its turn ends.
 * Keys: `turn` [threadId], `command` [threadId, itemId].
 */
export const CODEX_RELAY_WORK_MARKERS: ProviderRelayWorkMarkers = {
  agent: CODEX_RELAY_AGENT,
  ackFloor: createCodexRelayAckFloor,
  continuation: CODEX_RELAY_ITEM_CONTINUATION,
  // Codex opens a command's item before asking to run it.
  startApprovals: [CODEX_COMMAND_APPROVAL_METHOD],
  markers: [
    { group: 'turn', name: 'turn/started', effect: 'start', key: [THREAD] },
    { group: 'turn', name: 'turn/completed', effect: 'end', key: [THREAD] },
    { group: 'turn', name: 'thread/closed', effect: 'end', key: [THREAD] },
    {
      group: 'command',
      name: 'item/started',
      effect: 'start',
      when: [COMMAND, NOT_INTERACTION, RUNNING],
      key: [THREAD, [['params', 'item', 'id']]]
    },
    {
      group: 'command',
      name: 'item/started',
      effect: 'end',
      when: [COMMAND, { ...RUNNING, not: true }],
      key: [THREAD, [['params', 'item', 'id']]]
    },
    {
      group: 'command',
      name: 'item/completed',
      effect: 'end',
      when: [COMMAND],
      key: [THREAD, [['params', 'item', 'id']]]
    },
    // Codex stops a closed thread's processes first, so none of them reports its own end.
    { group: 'command', name: 'thread/closed', effect: 'end', key: [THREAD] }
  ]
}

/** The kept agent's answer to the first app's `initialize`; null when no app ever initialized it
 *  (its spawn reply was lost), so this app initializes it as a new one. */
export function keptInitializeResult(
  child: Pick<RelayedProviderChild, 'attachResult' | 'initializeLine'>
): unknown {
  if (child.attachResult?.initializeResultSent !== true) {
    return null
  }
  const line = child.initializeLine
  if (line === null) {
    return {}
  }
  try {
    const message: { result?: unknown } = JSON.parse(line)
    return message.result ?? {}
  } catch {
    return {}
  }
}

/** How an app-server rides the terminal daemon: a chat's own, or (with its own markers) a shared one. */
export type CodexAppServerRelayAs = Omit<ProviderRelayLaunch, 'markers' | 'passWhileHeld'> & {
  /** Set for a shared server; a chat's own uses Codex's. */
  markers?: ProviderRelayLaunch['markers']
  toolsKey?: () => Promise<string>
}

export function codexRelayLaunch(
  relayAs: CodexAppServerRelayAs,
  passWhileHeld: (line: string) => boolean
): ProviderRelayLaunch {
  const { toolsKey: _toolsKey, ...rest } = relayAs
  return { ...rest, markers: rest.markers ?? CODEX_RELAY_WORK_MARKERS, passWhileHeld }
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.values(value).every((entry) => typeof entry === 'string')
  )
}

/** The key of the MCP servers a Codex launch passes in `threadConfig` (none: 'none'). */
export function codexLaunchToolsKey(
  threadConfig: Readonly<Record<string, unknown>> | undefined,
  homeContext?: CodexHomeContext
): Promise<string> {
  const byName = new Map<
    string,
    {
      url?: string
      headers?: Record<string, string>
      command?: string
      args?: string[]
      env?: Record<string, string>
    }
  >()
  for (const [key, value] of Object.entries(threadConfig ?? {})) {
    if (!key.startsWith('mcp_servers.')) {
      continue
    }
    const rest = key.slice('mcp_servers.'.length)
    const dot = rest.lastIndexOf('.')
    if (dot <= 0) {
      continue
    }
    const name = rest.slice(0, dot)
    const field = rest.slice(dot + 1)
    const entry = byName.get(name) ?? {}
    if (field === 'url' && typeof value === 'string') {
      entry.url = value
    } else if (field === 'http_headers' && isStringRecord(value)) {
      entry.headers = value
    } else if (field === 'command' && typeof value === 'string') {
      entry.command = value
    } else if (field === 'args' && Array.isArray(value)) {
      entry.args = value.filter((item): item is string => typeof item === 'string')
    } else if (field === 'env' && isStringRecord(value)) {
      entry.env = value
    }
    byName.set(name, entry)
  }
  const identities: McpServerIdentity[] = [...byName.entries()]
    .filter(([, entry]) => entry.url !== undefined || entry.command !== undefined)
    .map(([name, entry]) => ({
      name,
      ...(entry.url !== undefined
        ? { type: 'http', url: entry.url, ...(entry.headers ? { headers: entry.headers } : {}) }
        : {}),
      ...(entry.command !== undefined
        ? {
            type: 'stdio',
            command: entry.command,
            ...(entry.args ? { args: entry.args } : {}),
            ...(entry.env ? { env: entry.env } : {})
          }
        : {})
    }))
  const key = mcpServerSetKey(identities)
  if (!homeContext) {
    return key
  }
  const { model, window, compact } = homeContext
  const stamp = createHash('sha256')
    .update(JSON.stringify([model, window, compact]))
    .digest('hex')
  return key.then((value) => `${value}:home-context-${stamp}`)
}

/** The keep spec noting the MCP server set this Codex app-server launched with. */
export function codexRelayKeepFor(toolsKey?: string): ProviderRelayKeepSpec | undefined {
  return toolsKey
    ? {
        answers: [LAUNCH_NOTE_KEEP_ANCHOR],
        lines: [],
        outstanding: [],
        note: TOOLS_NOTE + toolsKey
      }
    : undefined
}

function codexKeptToolsOutgrown(
  child: Pick<RelayedProviderChild, 'attachResult'>,
  currentKey: string
): boolean {
  const words = child.attachResult?.launchNote?.split(' ') ?? []
  const word = words.find((each) => each.startsWith(TOOLS_NOTE))
  return word === undefined || word.slice(TOOLS_NOTE.length) !== currentKey
}

/** See `StructuredAgentSessionAdapter.keptLaunchOutgrown`, for a reattached Codex app-server. */
export function codexKeptLaunchOutgrown(
  child: RelayedProviderChild,
  currentKey: string,
  appBound?: true
): NonNullable<NonNullable<CodexAppServerConnection['relay']>['launchOutgrown']> {
  const owed = appBound === true || codexKeptToolsOutgrown(child, currentKey)
  return async (toolsOutdated, owesWork) => {
    if (!owed && !toolsOutdated) {
      return child.replayAcked() ? undefined : false
    }
    if (await owesWork()) {
      return false
    }
    await settleRelayedReplay(child)
    if (!child.replayAcked()) {
      return owed ? 'pending' : false
    }
    return owed || undefined
  }
}

export type OpenedCodexRelay = RelayedProviderProcess & {
  connectionRelay: NonNullable<CodexAppServerConnection['relay']>
}

/** Spawns or reattaches a Codex app-server under the terminal daemon with its MCP-set launch note. */
export async function openRelayedCodexAppServer(
  launch: ProviderProcessLaunch,
  relayAs: CodexAppServerRelayAs,
  requestFloor: () => number
): Promise<OpenedCodexRelay | null> {
  const currentToolsKey = relayAs.toolsKey ? await relayAs.toolsKey().catch(() => '') : undefined
  const keep = relayAs.keep ?? codexRelayKeepFor(currentToolsKey || undefined)
  const relayed = await launchRelayedProviderProcess(
    launch,
    codexRelayLaunch({ ...relayAs, ...(keep ? { keep } : {}) }, (line) =>
      isCodexAnswerAbove(line, requestFloor())
    )
  )
  if (!relayed) {
    return null
  }
  const launchOutgrown =
    relayed.reattached && currentToolsKey !== undefined
      ? codexKeptLaunchOutgrown(
          relayed.child,
          currentToolsKey,
          relayAs.only === 'reattach' ? true : undefined
        )
      : undefined
  const settleReplayForOutgrown = relayed.reattached
    ? async (): Promise<boolean> => {
        if (relayed.child.replayAcked()) {
          return true
        }
        await settleRelayedReplay(relayed.child)
        return relayed.child.replayAcked()
      }
    : undefined
  const connectionRelay = codexConnectionRelay(
    relayed,
    !relayAs.markers,
    launchOutgrown,
    settleReplayForOutgrown
  )
  if (relayed.reattached && currentToolsKey !== undefined) {
    const previous = relayed.child.attachResult?.launchNote
      ?.split(' ')
      .find((word) => word.startsWith(TOOLS_NOTE))
    const stamp = (key?: string) => key?.split(':home-context')[1]
    connectionRelay.homeContextChanged = stamp(previous) !== stamp(currentToolsKey)
  }
  return { ...relayed, connectionRelay }
}

/** What a Codex connection exposes of its relayed app-server. */
export function codexConnectionRelay(
  relayed: {
    child: Pick<
      RelayedProviderChild,
      'releaseOutput' | 'attachResult' | 'handedOff' | 'outcomeLost'
    > & {
      relayId?: string
      stdout?: Partial<Pick<RelayedProviderChild['stdout'], 'relayRecords'>>
    }
    reattached: boolean
    keep?: () => Promise<void>
  },
  ownServer = true,
  launchOutgrown?: NonNullable<CodexAppServerConnection['relay']>['launchOutgrown'],
  settleReplayForOutgrown?: NonNullable<
    CodexAppServerConnection['relay']
  >['settleReplayForOutgrown']
): NonNullable<CodexAppServerConnection['relay']> {
  const { child, reattached, keep } = relayed
  return {
    ...(child.relayId ? { relayId: child.relayId } : {}),
    reattached,
    ownServer,
    ...(keep ? { keep } : {}),
    ...(launchOutgrown ? { launchOutgrown } : {}),
    ...(settleReplayForOutgrown ? { settleReplayForOutgrown } : {}),
    releaseOutput: () => child.releaseOutput(),
    handedOff: () => child.handedOff,
    outcomeLost: () => child.outcomeLost === true,
    endedWork: () => child.attachResult?.endedWork,
    openWork: () => child.attachResult?.openWork,
    recordSeq: () => child.stdout?.relayRecords?.seq?.() ?? null,
    replayThrough: () => child.attachResult?.replayThroughSeq ?? 0
  }
}

/** The notification being handled came from output spooled before this attach. */
export function isCodexRelayReplay(relay: CodexAppServerConnection['relay']): boolean {
  if (relay?.reattached !== true) {
    return false
  }
  const seq = relay.recordSeq?.() ?? null
  return seq !== null && seq <= (relay.replayThrough?.() ?? 0)
}
