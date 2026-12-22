import {
  sessionHistoryBinaryNames,
  type StructuredAgentResumeInvocation,
  type StructuredAgentSessionHistory
} from '../../native-chat/conversation-adoption/structured-agent-cli-conversations'
import type { StructuredAgentRuntimeMetadata } from '../../runtime/agent-session/installation/structured-agent-runtime-registration-types'
import { ORCA_CLI_BASENAME } from '../../../shared/cli/orca-cli-invocations'
import { commandName, commandProgramIndex, shellCommands } from './shell-command-words'
import type { StructuredAgentId } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import type { AgentSessionConversationView } from '../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { isCursorAcpSessionStorePath } from '../../../shared/ai-vault/session-display/cursor-acp-session-path'
import {
  isOrcaJournalSessionPath,
  splitOrcaJournalSessionPath
} from '../../../shared/ai-vault/session-display/orca-journal-session-path'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { agentArgTerminatorIndex } from '../../../shared/agent-session/options/launch/agent-session-option-agent-args'
import type { AgentSessionConversationKeys } from '../../runtime/agent-session/records/agent-session-conversation-key-index'
import {
  STRUCTURED_AGENT_RUNTIME_METADATA,
  structuredAgentRuntimeMetadata
} from '../../runtime/agent-session/installation/structured-agent-runtime-metadata'
import {
  conversationFamily,
  recordConversationKey
} from '../../native-chat/conversation-adoption/structured-conversation-key'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  displacedForEntry,
  listOwnershipWithDisplaced,
  listStructuredProviderSessionOwnership,
  withDisplacedEntries,
  type StructuredProviderSessionOwnership
} from '../../native-chat/agent-session-wire/host/structured-provider-session-ownership'

// Each row asks the store's ownership index, so a projection never walks every saved chat.
export function historyRowOwnershipLookup():
  | ((row: {
      agent: string
      sessionId: string
      filePath?: string
    }) => StructuredProviderSessionOwnership | null)
  | null {
  const host = getStructuredAgentSessionHost()
  if (!host) {
    return null
  }
  const { store } = host.deps
  // A long chain's links can fill a page, so each chat is projected once per projection.
  const projected = new Map<string, Map<string, StructuredProviderSessionOwnership[]>>()
  const ownedBy = (view: AgentSessionConversationView) => {
    let byKey = projected.get(view.sessionId)
    if (!byKey) {
      byKey = Map.groupBy(listStructuredProviderSessionOwnership([view]), ownershipKey)
      projected.set(view.sessionId, byKey)
    }
    return byKey
  }
  return (row) => {
    const journal = row.filePath ? splitOrcaJournalSessionPath(row.filePath) : null
    if (journal) {
      const view = store.getConversation(journal.orcaSessionId)
      return view && view.location.executionHostId === LOCAL_EXECUTION_HOST_ID
        ? journalConversationOwnership(view, row.sessionId)
        : null
    }
    // Per provider the first head link, else the first link, in listing order.
    const owners = historyRowOwners(row.agent)
    const found = owners.flatMap((owner) => {
      const key = ownershipKey({ provider: owner, providerSessionId: row.sessionId })
      const owned = store
        .conversationsKeyedBy(ownershipKeys, key.toLowerCase())
        .flatMap((view) => ownedBy(view).get(key) ?? [])
      return owned.find((ownership) => ownership.role === 'head') ?? owned[0] ?? []
    })
    const matched = found.find((ownership) => ownership.role === 'head') ?? found[0] ?? null
    if (matched) {
      return matched
    }
    for (const owner of owners) {
      for (const entry of store.findOwnedConversations?.(owner, row.sessionId) ?? []) {
        const displaced = displacedForEntry(store, entry)
        if (displaced) {
          return displaced
        }
      }
    }
    if (row.filePath) {
      return null
    }
    // Redacted search rows without a filePath may carry an Orca sessionId when no provider handle exists yet.
    const direct = store.getConversation(row.sessionId)
    return direct &&
      direct.location.executionHostId === LOCAL_EXECUTION_HOST_ID &&
      owners.includes(direct.provider)
      ? journalConversationOwnership(direct, row.sessionId)
      : null
  }
}

export type HistoryRowWithOwner<Row> = {
  row: Row
  ownership: StructuredProviderSessionOwnership | null
  filePath?: string
}

/** Every conversation a chat held opens and deletes that one chat, so it lists once: its best head row, else its first. */
export function oneRowPerChat<Row>(rows: readonly HistoryRowWithOwner<Row>[]): Row[] {
  const kept = new Map<string, { index: number; priority: number }>()
  rows.forEach(({ ownership, filePath }, index) => {
    if (!ownership) {
      return
    }
    const priority = chatRowPriority(ownership, filePath)
    const current = kept.get(ownership.sessionId)
    if (!current || priority > current.priority) {
      kept.set(ownership.sessionId, { index, priority })
    }
  })
  return rows.flatMap(({ row, ownership }, index) =>
    !ownership || kept.get(ownership.sessionId)?.index === index ? [row] : []
  )
}

function chatRowPriority(
  ownership: StructuredProviderSessionOwnership,
  filePath: string | undefined
): number {
  if (ownership.role !== 'head') {
    return 0
  }
  if (filePath && isCursorAcpSessionStorePath(filePath)) {
    return 1
  }
  if (filePath && isOrcaJournalSessionPath(filePath)) {
    return 2
  }
  return 3
}

function journalConversationOwnership(
  view: AgentSessionConversationView,
  rowSessionId: string
): StructuredProviderSessionOwnership {
  const head = view.providerHandleChain.at(-1)
  const history = structuredAgentRuntimeMetadata(view.provider)?.sessionHistory
  const headKey = head ? recordConversationKey(view, head) : null
  const providerSessionId = (head && history ? history.rowSessionId(head) : null) ?? rowSessionId
  return {
    executionHostId: view.location.executionHostId,
    sessionId: view.sessionId,
    wslDistro: view.location.wslDistro,
    workspaceId: view.location.workspaceId,
    ...(view.launchDirectory ? { launchDirectory: view.launchDirectory } : {}),
    provider: view.provider,
    providerSessionId,
    conversationName: view.conversationName,
    leaseNeverAcquired: view.leaseNeverAcquired,
    ownerObservation: view.ownerObservation,
    role: 'head',
    key: headKey ?? {
      family: conversationFamily(view.provider),
      id: providerSessionId,
      home: view.accountHome
    }
  }
}

/** Whether a deleted chat held the row's conversation: Orca never lists or resumes it again. */
export function historyRowOfDeletedChat():
  | ((row: { agent: string; sessionId: string }) => boolean)
  | null {
  // Absent on a store opened before any delete could be read.
  const store = getStructuredAgentSessionHost()?.deps.store
  const deleted = store?.deletedChats
  if (!store || !deleted) {
    return null
  }
  return (row) =>
    historyRowOwners(row.agent).some(
      (provider) =>
        store.isDeletedConversation?.(provider, row.sessionId) ??
        deleted.hasConversation({ provider, providerSessionId: row.sessionId })
    )
}

const ownershipKey = (ownership: { provider: string; providerSessionId: string }): string =>
  `${ownership.provider}\0${ownership.providerSessionId}`

/** Chats whose active chain holds this History row's conversation. */
export const chatsHoldingConversation = (
  store: NonNullable<ReturnType<typeof getStructuredAgentSessionHost>>['deps']['store'],
  conversation: { provider: string; providerSessionId: string }
): AgentSessionConversationView[] =>
  store.conversationsKeyedBy(ownershipKeys, ownershipKey(conversation).toLowerCase())

// Every link of a chat whose agent lists history, as `listStructuredProviderSessionOwnership` keys it.
const ownershipKeys: AgentSessionConversationKeys = ({ provider, providerHandleChain }) => {
  const history = structuredAgentRuntimeMetadata(provider)?.sessionHistory
  return history
    ? providerHandleChain.map((link) =>
        ownershipKey({ provider, providerSessionId: history.rowSessionId(link) }).toLowerCase()
      )
    : []
}

/** One history row agent can correspond to several chat providers. */
const HISTORY_ROW_OWNERS = new Map<string, StructuredAgentId[]>()
for (const { definition, sessionHistory } of STRUCTURED_AGENT_RUNTIME_METADATA) {
  for (const rowAgent of sessionHistory.rowAgents) {
    HISTORY_ROW_OWNERS.set(rowAgent, [
      ...(HISTORY_ROW_OWNERS.get(rowAgent) ?? []),
      definition.agent
    ])
  }
}

export function historyRowOwners(rowAgent: string): readonly StructuredAgentId[] {
  return HISTORY_ROW_OWNERS.get(rowAgent) ?? []
}
/** Match path-derived ownership only within the request's local or WSL distro namespace. */
export function ownershipMatchesResumePath(
  ownership: Pick<StructuredProviderSessionOwnership, 'providerSessionId' | 'wslDistro'>,
  filePath: string
): boolean {
  const requestDistro = parseWslUncPath(filePath)?.distro.toLowerCase() ?? null
  if ((ownership.wslDistro?.toLowerCase() ?? null) !== requestDistro) {
    return false
  }
  const segments = filePath.split(/[\\/]/)
  const fileName = segments.at(-1) ?? ''
  return (
    fileName.includes(ownership.providerSessionId) ||
    segments.at(-2) === ownership.providerSessionId
  )
}

export type ResumeInvocation = StructuredAgentResumeInvocation & {
  provider: StructuredAgentId
  history: StructuredAgentSessionHistory
  /** Command index within a compound shell line (0 for the first command or argv array). */
  commandIndex: number
  /** Launcher prefix words before the agent binary, used to detect cwd-changing wrappers. */
  launcherWords: readonly string[]
}

/** Exact CLI targets can share History's index. Titles, prefixes and paths may need every row. */
export function resumeCommandOwners(invocations: readonly ResumeInvocation[]) {
  const store = getStructuredAgentSessionHost()?.deps.store
  if (!store) {
    return []
  }
  const [one] = invocations
  if (invocations.length === 1 && one?.target && !one.history.resumeTargetMatches) {
    const key = ownershipKey({ provider: one.provider, providerSessionId: one.target })
    const live = listStructuredProviderSessionOwnership(
      store.conversationsKeyedBy(ownershipKeys, key.toLowerCase())
    )
    return withDisplacedEntries(
      store,
      live,
      store.findOwnedConversationsIgnoreCase?.(one.provider, one.target) ?? []
    )
  }
  return listOwnershipWithDisplaced(store, store.listConversations(), (entry) =>
    invocations.some((invocation) => resumesOwnedSession(invocation, entry))
  )
}

export function resumesOwnedSession(
  invocation: ResumeInvocation,
  ownership: { provider: string; providerSessionId: string }
): boolean {
  if (invocation.provider !== ownership.provider) {
    return false
  }
  // A targetless resume could open any owned session, so require a provably different target.
  if (invocation.target === null) {
    return true
  }
  const matches = invocation.history.resumeTargetMatches ?? sameIdInAnyCase
  return matches(invocation.target, ownership.providerSessionId)
}

function sameIdInAnyCase(target: string, rowSessionId: string): boolean {
  return target.toLowerCase() === rowSessionId.toLowerCase()
}

export function parseResumeInvocations(command: string | readonly string[]): ResumeInvocation[] {
  // One binary can run the chats of several agents; a resume of it is checked against each.
  const binaries = new Map<string, StructuredAgentRuntimeMetadata[]>()
  for (const registration of STRUCTURED_AGENT_RUNTIME_METADATA) {
    for (const name of sessionHistoryBinaryNames(registration.sessionHistory)) {
      binaries.set(name, [...(binaries.get(name) ?? []), registration])
    }
  }
  // Match programs only; agent names in arguments and prompts cannot resume sessions.
  const invocations: ResumeInvocation[] = []
  let commandIndex = 0
  for (const words of typeof command === 'string' ? shellCommands(command) : [command]) {
    const index = commandIndex++
    const program = commandProgramIndex(words, process.platform === 'win32')
    if (program < 0) {
      continue
    }
    const binary = commandName(words[program] ?? '')
    const teams = words[program + 1] === 'claude-teams' && ORCA_CLI_BASENAME.test(binary)
    const args = words.slice(program + (teams ? 2 : 1))
    const launcherWords = words.slice(0, program)
    for (const registration of binaries.get(teams ? 'claude' : binary) ?? []) {
      const history = registration.sessionHistory
      const resumeArgs = history.parseResumeAfterTerminator
        ? args
        : args.slice(0, agentArgTerminatorIndex(registration.definition.agent, args))
      const invocation = history.parseResumeArgs(resumeArgs)
      if (invocation) {
        invocations.push({
          ...invocation,
          provider: registration.definition.agent,
          history,
          commandIndex: index,
          launcherWords
        })
      }
    }
  }
  return invocations
}
