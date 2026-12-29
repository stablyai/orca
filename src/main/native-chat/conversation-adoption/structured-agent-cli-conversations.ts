import { isAbsolute } from 'node:path'
import { admitTranscriptPath } from '../transcript-discovery/transcript-path-admission'
import {
  isLegacyAgentSessionAccountHome,
  type AgentSessionAccountHome
} from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentSessionProviderHandle } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { AiVaultAgent } from '../../../shared/ai-vault/contracts/ai-vault-types'
import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'
import {
  getTuiAgentDetectCommands,
  isTuiAgent,
  TUI_AGENT_CONFIG
} from '../../../shared/agent-launch/catalog/tui-agent-config'
import { sessionIdFromFileName } from '../../ai-vault/parsing/session-scanner-accumulator'

export type StructuredAgentTranscriptImportSettings = {
  codexManagedAccounts?: readonly { managedHomePath: string }[]
}

export type StructuredAgentTranscriptImport = {
  /** Only native files can be read directly by a different agent. */
  readableContext: { kind: 'file' } | { kind: 'container' }
  /** First transcript hit wins; order preferred account homes first. */
  accountHomeCandidates: (input: {
    settings: StructuredAgentTranscriptImportSettings
    selectedAccountHome: AgentSessionAccountHome
    launchEnv?: NodeJS.ProcessEnv
    providerSessionId?: string
    transcriptPath?: string
  }) => AgentSessionAccountHome[] | Promise<AgentSessionAccountHome[]>
  /** Admission and lookup share one store path; null means this account has none. */
  conversationStore: (input: {
    accountHome: AgentSessionAccountHome
    launchEnv: NodeJS.ProcessEnv
  }) => string | null
  admitTranscriptPath: (input: { store: string; transcriptPath: string }) => Promise<string | null>
  findTranscript: (input: {
    providerSessionId: string
    store: string
    launchEnv: NodeJS.ProcessEnv
    workspaceCwd: string
    strictErrors?: boolean
  }) => Promise<string | null>
  /** Pi handles name the transcript path rather than conversation ID. */
  handleNamesTranscript?: true
}

/** Relative stores are invalid for both lookup and admission. */
export function absoluteConversationStore(path: string | null | undefined): string | null {
  const trimmed = path?.trim()
  return trimmed && isAbsolute(trimmed) ? trimmed : null
}

export function directoryTranscriptImport(directories: {
  conversationStore: (input: {
    accountHomePath: string
    launchEnv: NodeJS.ProcessEnv
  }) => string | null
  accountHomeCandidates: (input: {
    settings: StructuredAgentTranscriptImportSettings
    selectedAccountHomePath: string
  }) => string[]
  /** Never derive fallback roots outside this store. */
  findTranscript: (input: {
    providerSessionId: string
    store: string
    launchEnv: NodeJS.ProcessEnv
    workspaceCwd: string
    strictErrors?: boolean
  }) => Promise<string | null>
  /** Narrows admission to paths laid out this way inside the store. */
  admitsRelativePath?: (relativePath: string) => boolean
  handleNamesTranscript?: true
}): StructuredAgentTranscriptImport {
  return {
    readableContext: { kind: 'file' },
    conversationStore: ({ accountHome, launchEnv }) =>
      isLegacyAgentSessionAccountHome(accountHome)
        ? absoluteConversationStore(
            directories.conversationStore({ accountHomePath: accountHome.path, launchEnv })
          )
        : null,
    admitTranscriptPath: async ({ store, transcriptPath }) => {
      const admitted = await admitTranscriptPath(store, transcriptPath)
      return admitted && (directories.admitsRelativePath?.(admitted.relativePath) ?? true)
        ? admitted.path
        : null
    },
    ...(directories.handleNamesTranscript ? { handleNamesTranscript: true } : {}),
    accountHomeCandidates: ({ settings, selectedAccountHome }) =>
      isLegacyAgentSessionAccountHome(selectedAccountHome)
        ? directories
            .accountHomeCandidates({ settings, selectedAccountHomePath: selectedAccountHome.path })
            .map((path) => path.trim())
            .filter((path) => path.length > 0)
            .map((path) => ({ variable: selectedAccountHome.variable, path }))
        : [],
    findTranscript: (input) => directories.findTranscript(input)
  }
}

/** null permits any conversation, e.g. bare --continue.
 *  `scope: 'cwd'` marks targetless invocations that only resume sessions in the process's
 *  working directory (e.g. `claude --continue`).
 *  `opensPicker` marks targetless invocations where the user picks inside the CLI, from any project
 *  (e.g. bare `claude --resume`); only a chat that may still be writing refuses one. */
export type StructuredAgentResumeInvocation = {
  target: string | null
  scope?: 'cwd'
  opensPicker?: true
}

export type StructuredAgentSessionHistory = {
  /** One CLI may own rows under several names; these also identify terminal-resume binaries. */
  rowAgents: readonly AiVaultAgent[]
  /** Terminal-resume agents when this CLI has no Session History scanner row agent yet. */
  resumeAgents?: readonly TuiAgent[]
  rowSessionId: (link: { handle: Pick<AgentSessionProviderHandle, 'nativeId'> }) => string
  /** Receives only the words before `--` unless `parseResumeAfterTerminator` is set. */
  parseResumeArgs: (args: readonly string[]) => StructuredAgentResumeInvocation | null
  /** Pass full argv including `--` when the CLI can still parse resume flags after `--`. */
  parseResumeAfterTerminator?: true
  /** Defaults to case-insensitive rowSessionId equality. */
  resumeTargetMatches?: (target: string, rowSessionId: string) => boolean
}

export type StructuredAgentCliConversations = {
  transcriptImport: StructuredAgentTranscriptImport | null
  sessionHistory: StructuredAgentSessionHistory
}

/** Match binary basenames case-insensitively, with or without .exe. */
export function sessionHistoryBinaryNames(history: StructuredAgentSessionHistory): string[] {
  const rowTuiAgents = history.rowAgents.filter(isTuiAgent)
  const agents: readonly TuiAgent[] = history.resumeAgents?.length
    ? [...new Set<TuiAgent>([...rowTuiAgents, ...history.resumeAgents])]
    : rowTuiAgents
  const binaries = new Set<string>()
  for (const agent of agents) {
    const config = TUI_AGENT_CONFIG[agent]
    for (const command of [config.expectedProcess, ...getTuiAgentDetectCommands(config)]) {
      const binary = command.toLowerCase()
      binaries.add(binary)
      binaries.add(`${binary}.exe`)
    }
  }
  return [...binaries]
}

/** Marker flags match case-insensitively; another option is never a target. */
export function resumeInvocationAfterMarker(
  args: readonly string[],
  markers: readonly string[]
): StructuredAgentResumeInvocation | null {
  return invocationAfter(
    args,
    args.findIndex((token) => markers.includes(token.toLowerCase()))
  )
}

function invocationAfter(
  args: readonly string[],
  markerIndex: number
): StructuredAgentResumeInvocation | null {
  if (markerIndex === -1) {
    return null
  }
  const candidate = args[markerIndex + 1]
  return { target: candidate && !candidate.startsWith('-') ? candidate : null }
}

/** Parse marker values, including --marker=value, or target-less flags, with exact CLI option
 *  matching. With `markerTargetWins`, a marker target beats a target-less flag (`--resume id -c`
 *  resumed `id`); by default any target-less flag wins, as it always has. */
export function resumeInvocationFromOptions(
  args: readonly string[],
  options: { targetless: readonly string[]; markers: readonly string[]; markerTargetWins?: boolean }
): StructuredAgentResumeInvocation | null {
  const hasTargetless = args.some((token) => options.targetless.includes(token))
  // By default a target-less flag wins, as it always has; only markerTargetWins lets a marker win.
  if (hasTargetless && !options.markerTargetWins) {
    return { target: null }
  }
  const inline = args.find((token) =>
    options.markers.some((marker) => token.startsWith(`${marker}=`))
  )
  if (inline !== undefined) {
    const target = inline.slice(inline.indexOf('=') + 1)
    return { target: target.length > 0 ? target : null }
  }
  const marker = invocationAfter(
    args,
    args.findIndex((token) => options.markers.includes(token))
  )
  if (marker?.target != null) {
    return marker
  }
  if (hasTargetless) {
    return { target: null }
  }
  return marker
}

const SESSION_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** For CLIs that read a non-UUID resume value as a session title, which may name any of the folder's sessions. */
export function titleSearchResumeAsTargetless(
  invocation: StructuredAgentResumeInvocation | null
): StructuredAgentResumeInvocation | null {
  return invocation?.target && !SESSION_UUID.test(invocation.target) ? { target: null } : invocation
}

/** Match session IDs, ID prefixes or transcript paths against History’s filename ID. */
export function sessionFileResumeTargetMatches(target: string, rowSessionId: string): boolean {
  const id = rowSessionId.toLowerCase()
  return id.startsWith(target.toLowerCase()) || sessionIdFromFileName(target).toLowerCase() === id
}
