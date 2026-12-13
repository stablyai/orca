import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import {
  directoryTranscriptImport,
  type StructuredAgentTranscriptImport
} from '../native-chat/conversation-adoption/structured-agent-cli-conversations'
import { agentSessionRefusalError } from '../../shared/agent-session/failures/agent-session-wire-refusals'
import {
  agentSessionAccountHomePath,
  type AgentSessionAccountHome
} from '../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { isTranscriptFile } from '../native-chat/transcript-discovery/transcript-file-presence'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import { agyUsesApiKey, isAntigravityHostAccountHome } from './antigravity-host-acp'
import {
  antigravitySessionSlotDir,
  resolveAntigravitySessionSlot
} from './antigravity-session-store'

/** agy keeps terminal conversations here; the host's `agy acp` reads and writes the same store. */
const AGY_CONVERSATION_FOLDER = 'antigravity-cli'
// agy may compact transcript.jsonl; the full transcript keeps every step.
const FULL_TRANSCRIPT = 'transcript_full.jsonl'
const COMPACT_TRANSCRIPT = 'transcript.jsonl'
const CONVERSATION_ID = /^[A-Za-z0-9][A-Za-z0-9-]{0,127}$/

function isAgyHome(path: string): boolean {
  return isAntigravityHostAccountHome({ variable: 'GEMINI_HOME', path })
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

/** Looks up an Antigravity chat's transcript in its per-session slot first, falling back to canonical store. */
export async function findAntigravitySessionTranscript(input: {
  sessionId: string
  providerSessionId: string
  accountHome: AgentSessionAccountHome
  launchEnv: NodeJS.ProcessEnv
  dataDirectory?: string
}): Promise<string | null> {
  const canonicalStore = ANTIGRAVITY_TRANSCRIPT_IMPORT.conversationStore({
    accountHome: input.accountHome,
    launchEnv: input.launchEnv
  })
  const dataDir = input.dataDirectory ?? getProfileUserDataPath()
  const geminiDir = agentSessionAccountHomePath(input.accountHome)
  const stores = [
    ...new Set([
      antigravitySessionSlotDir(dataDir, input.sessionId),
      ...(geminiDir
        ? [resolveAntigravitySessionSlot(dataDir, input.sessionId, geminiDir).slotDir]
        : []),
      ...(canonicalStore ? [canonicalStore] : [])
    ])
  ]
  for (const store of stores) {
    const found = await ANTIGRAVITY_TRANSCRIPT_IMPORT.findTranscript({
      providerSessionId: input.providerSessionId,
      store,
      launchEnv: input.launchEnv,
      workspaceCwd: ''
    })
    if (found) {
      return found
    }
  }
  return null
}
