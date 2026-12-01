import { homedir } from 'node:os'
import { basename, dirname, join, posix, win32 } from 'node:path'
import {
  directoryTranscriptImport,
  type StructuredAgentTranscriptImport
} from '../native-chat/conversation-adoption/structured-agent-cli-conversations'
import { agentSessionRefusalError } from '../../shared/agent-session/failures/agent-session-wire-refusals'
import {
  agentSessionAccountHomePath,
  isLegacyAgentSessionAccountHome,
  type AgentSessionAccountHome
} from '../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { ANTIGRAVITY_ACP_HOME } from '../../shared/agent-session/lifecycle/provider-handles/antigravity-session-origin'
import { isTranscriptFile } from '../native-chat/transcript-discovery/transcript-file-presence'
import { antigravityOrcaHomeFolder } from './antigravity-agy-orca-home'
import { agyUsesApiKey, isAntigravityHostAccountHome } from './antigravity-host-acp'

/** agy keeps terminal conversations here; the host's `agy acp` reads and writes the same store. */
const AGY_CONVERSATION_FOLDER = 'antigravity-cli'
// agy may compact transcript.jsonl; the full transcript keeps every step.
const FULL_TRANSCRIPT = 'transcript_full.jsonl'
const COMPACT_TRANSCRIPT = 'transcript.jsonl'
const CONVERSATION_ID = /^[A-Za-z0-9][A-Za-z0-9-]{0,127}$/

function isAgyHome(path: string): boolean {
  return isAntigravityHostAccountHome({ variable: 'GEMINI_HOME', path })
}

function hostHomeCandidates(launchEnv: NodeJS.ProcessEnv, platform: NodeJS.Platform): string[] {
  const driveHome =
    launchEnv.HOMEDRIVE && launchEnv.HOMEPATH
      ? `${launchEnv.HOMEDRIVE}${launchEnv.HOMEPATH}`
      : undefined
  const defaultHomes = platform === process.platform ? [homedir()] : []
  const candidates =
    platform === 'win32'
      ? [launchEnv.USERPROFILE, driveHome, launchEnv.HOME, ...defaultHomes]
      : [launchEnv.HOME, launchEnv.USERPROFILE, driveHome, ...defaultHomes]
  return [
    ...new Set(
      candidates.map((entry) => entry?.trim()).filter((entry): entry is string => Boolean(entry))
    )
  ]
}

/** Chat-to-terminal forks read transcripts from Orca's managed homes or the host's .gemini store. */
export function resolveAntigravityChatConversationStores(
  accountHome: AgentSessionAccountHome,
  launchEnv: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): string[] {
  if (!isLegacyAgentSessionAccountHome(accountHome)) {
    return []
  }
  const pathOps = platform === 'win32' ? win32 : posix
  const absoluteStore = (candidate: string): string | null => {
    const trimmed = candidate.trim()
    return trimmed && pathOps.isAbsolute(trimmed) ? trimmed : null
  }
  if (antigravityOrcaHomeFolder(accountHome)) {
    const store = absoluteStore(pathOps.join(accountHome.path, ANTIGRAVITY_ACP_HOME))
    return store ? [store] : []
  }
  if (!isAntigravityHostAccountHome(accountHome)) {
    return []
  }
  return [
    ...new Set(
      [
        pathOps.join(accountHome.path, AGY_CONVERSATION_FOLDER),
        ...hostHomeCandidates(launchEnv, platform).map((home) =>
          pathOps.join(home, '.gemini', AGY_CONVERSATION_FOLDER)
        )
      ]
        .map(absoluteStore)
        .filter((store): store is string => Boolean(store))
    )
  ]
}

const directories = directoryTranscriptImport({
  // Orca's managed Antigravity server keeps a separate home that never holds these conversations.
  conversationStore: ({ accountHomePath }) =>
    isAgyHome(accountHomePath) ? join(accountHomePath, AGY_CONVERSATION_FOLDER) : null,
  // Only the host's own agy can open them, so an adopted chat pins agy's home and runs `agy acp`;
  // a missing, outdated or signed-out agy then fails the chat's start like any host chat.
  // HOME (Git Bash, MSYS) can differ from the USERPROFILE home agy itself uses on Windows.
  accountHomeCandidates: ({ selectedAccountHomePath }) => [
    ...new Set([
      ...(isAgyHome(selectedAccountHomePath) ? [selectedAccountHomePath] : []),
      join(homedir(), '.gemini')
    ])
  ],
  findTranscript: async ({ providerSessionId, store }) => {
    if (!CONVERSATION_ID.test(providerSessionId)) {
      return null
    }
    const logs = join(store, 'brain', providerSessionId, '.system_generated', 'logs')
    for (const name of [FULL_TRANSCRIPT, COMPACT_TRANSCRIPT]) {
      if (await isTranscriptFile(join(logs, name))) {
        return join(logs, name)
      }
    }
    return null
  }
})

export const ANTIGRAVITY_TRANSCRIPT_IMPORT: StructuredAgentTranscriptImport = {
  ...directories,
  // A host chat drops inherited API keys, so an agy set up for one would fail every prompt.
  accountHomeCandidates: async (input) => {
    const homes = await directories.accountHomeCandidates(input)
    const usable = await Promise.all(
      homes.map(
        async (home) => !(await agyUsesApiKey(dirname(agentSessionAccountHomePath(home) ?? '')))
      )
    )
    const candidates = homes.filter((_, index) => usable[index])
    if (homes.length > 0 && candidates.length === 0) {
      throw agentSessionRefusalError(
        'structured_agent_session_unsupported',
        { reason: 'hostUnsupported' },
        'agy is set up with an API key, which Antigravity Chat cannot use. Continue this conversation in the terminal.'
      )
    }
    return candidates
  },
  // A hook may name the compact transcript; import the full one beside it when it exists.
  admitTranscriptPath: async (input) => {
    const admitted = await directories.admitTranscriptPath(input)
    if (!admitted || basename(admitted) !== COMPACT_TRANSCRIPT) {
      return admitted
    }
    const full = join(dirname(admitted), FULL_TRANSCRIPT)
    // An unreadable full transcript leaves the admitted compact one.
    return (await isTranscriptFile(full).catch(() => false))
      ? ((await directories.admitTranscriptPath({ store: input.store, transcriptPath: full })) ??
          admitted)
      : admitted
  }
}
