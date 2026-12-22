import { isProfilePath, savedProfileStores } from './profiles/antigravity-profile-session'
import { lstat, realpath } from 'node:fs/promises'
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
import { ANTIGRAVITY_ACP_HOME } from '../../shared/agent-session/lifecycle/provider-handles/antigravity-session-origin'
import { hasAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { isDiscoverableSessionFile } from '../ai-vault/discovery/session-file-discovery'
import { isAntigravitySessionSlotTranscriptPath } from '../ai-vault/scanners/antigravity/session-scanner-antigravity-paths'
import { ANTIGRAVITY_SESSION_SLOT_SOURCE } from '../ai-vault/scanners/antigravity/session-scanner-antigravity-sources'
import { isTranscriptFile } from '../native-chat/transcript-discovery/transcript-file-presence'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import {
  ANTIGRAVITY_AGY_CHAT_HOME_FOLDER,
  antigravityOrcaHomeFolder
} from './antigravity-agy-orca-home'
import { agyUsesApiKey, isAntigravityHostAccountHome } from './antigravity-host-acp'
import {
  findInAntigravitySlots,
  validAntigravitySessionSlotRoots
} from './antigravity-session-slot-lookup'
import { agyProfileRoutingEnabled } from '../../shared/shell/launch/agents/agy-shell-function'
import {
  antigravitySessionSlotDir,
  resolveAntigravitySessionSlot
} from './antigravity-session-store'

/** agy keeps terminal conversations here; the host's `agy acp` reads and writes the same store. */
const AGY_CONVERSATION_FOLDER = 'antigravity-cli'
// agy may compact transcript.jsonl; the full transcript keeps every step.
const externalStore = () => join(homedir(), '.gemini', AGY_CONVERSATION_FOLDER)
/** Terminals keep a conversation in the store of the account they ran on, which may not be picked now. */
const accountStores = async (): Promise<string[]> =>
  agyProfileRoutingEnabled() && hasAppEnvironment()
    ? savedProfileStores(getProfileUserDataPath())
    : []
const FULL_TRANSCRIPT = 'transcript_full.jsonl'
const COMPACT_TRANSCRIPT = 'transcript.jsonl'
const CONVERSATION_ID = /^[A-Za-z0-9][A-Za-z0-9-]{0,127}$/

const isAgyHome = (path: string) => isAntigravityHostAccountHome({ variable: 'GEMINI_HOME', path })
const isAgyOrcaChatHome = (path: string) =>
  antigravityOrcaHomeFolder({ variable: 'GEMINI_HOME', path }) === ANTIGRAVITY_AGY_CHAT_HOME_FOLDER

async function firstFound<T>(from: readonly T[], find: (item: T) => Promise<string | null>) {
  for (const item of from) {
    const found = await find(item)
    if (found) {
      return found
    }
  }
  return null
}

async function findTranscriptInStore(store: string, id: string): Promise<string | null> {
  if (!CONVERSATION_ID.test(id)) {
    return null
  }
  const logs = join(store, 'brain', id, '.system_generated', 'logs')
  for (const name of [FULL_TRANSCRIPT, COMPACT_TRANSCRIPT]) {
    if (await isTranscriptFile(join(logs, name))) {
      return join(logs, name)
    }
  }
  return null
}

async function findAntigravitySlotTranscript(dataDir: string, id: string): Promise<string | null> {
  if (!CONVERSATION_ID.test(id)) {
    return null
  }
  let fallback: string | null = null
  const hit = await findInAntigravitySlots(dataDir, async (dir) => {
    const transcript = await findTranscriptInStore(dir, id)
    if (!transcript) {
      return null
    }
    const migrating = await lstat(join(dir, 'conversations', `${id}.db.migrating`)).then(
      () => true,
      () => false
    )
    return migrating ? ((fallback ??= transcript), null) : transcript
  })
  return hit ?? fallback
}

const directories = directoryTranscriptImport({
  conversationStore: ({ accountHomePath }) =>
    isProfilePath(accountHomePath) || isAgyHome(accountHomePath)
      ? join(accountHomePath, AGY_CONVERSATION_FOLDER)
      : isAgyOrcaChatHome(accountHomePath)
        ? join(accountHomePath, ANTIGRAVITY_ACP_HOME)
        : null,
  // HOME (Git Bash, MSYS) can differ from the USERPROFILE home agy itself uses on Windows.
  accountHomeCandidates: ({ selectedAccountHomePath }) => [
    ...new Set([
      ...(isAgyHome(selectedAccountHomePath) ? [selectedAccountHomePath] : []),
      join(homedir(), '.gemini')
    ])
  ],
  findTranscript: async ({ providerSessionId, store }) =>
    (await findTranscriptInStore(store, providerSessionId)) ??
    (isProfilePath(dirname(store))
      ? await findTranscriptInStore(externalStore(), providerSessionId)
      : null) ??
    (await firstFound(await accountStores(), (dir) =>
      findTranscriptInStore(dir, providerSessionId)
    )) ??
    (hasAppEnvironment()
      ? findAntigravitySlotTranscript(getProfileUserDataPath(), providerSessionId)
      : null)
})

async function admitInStoreOrSlot(store: string, transcriptPath: string): Promise<string | null> {
  const profile = isProfilePath(dirname(store))
  const direct =
    (await directories.admitTranscriptPath({ store, transcriptPath })) ??
    (profile
      ? await directories.admitTranscriptPath({ store: externalStore(), transcriptPath })
      : null) ??
    (await firstFound(await accountStores(), (dir) =>
      directories.admitTranscriptPath({ store: dir, transcriptPath })
    ))
  const name = basename(transcriptPath)
  if (direct || (name !== FULL_TRANSCRIPT && name !== COMPACT_TRANSCRIPT)) {
    return direct
  }
  const roots = hasAppEnvironment()
    ? await validAntigravitySessionSlotRoots(getProfileUserDataPath())
    : []
  for (const root of roots) {
    const [admitted, realRoot] = await Promise.all([
      directories.admitTranscriptPath({ store: root, transcriptPath }),
      realpath(root).catch(() => null)
    ])
    if (
      admitted &&
      realRoot &&
      isDiscoverableSessionFile(ANTIGRAVITY_SESSION_SLOT_SOURCE, realRoot, admitted)
    ) {
      return admitted
    }
  }
  return null
}

export const ANTIGRAVITY_TRANSCRIPT_IMPORT: StructuredAgentTranscriptImport = {
  ...directories,
  // A host chat drops inherited API keys, so an agy set up for one would fail every prompt;
  // Orca's managed antigravity-agy-chat home runs non-Google auth for slot conversations only.
  accountHomeCandidates: async (input) => {
    const selectedPath = agentSessionAccountHomePath(input.selectedAccountHome) ?? ''
    if (isProfilePath(selectedPath)) {
      return [input.selectedAccountHome]
    }
    if (isAgyOrcaChatHome(selectedPath)) {
      const tp = input.transcriptPath
      if (tp && isAntigravitySessionSlotTranscriptPath(tp)) {
        return [input.selectedAccountHome]
      }
      const id = input.providerSessionId
      const cliStore = externalStore()
      if (
        !tp &&
        !(id && (await findTranscriptInStore(cliStore, id))) &&
        (!(await agyUsesApiKey(homedir())) ||
          (hasAppEnvironment() &&
            id &&
            (await findAntigravitySlotTranscript(getProfileUserDataPath(), id))))
      ) {
        return [input.selectedAccountHome]
      }
    }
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
    const admitted = await admitInStoreOrSlot(input.store, input.transcriptPath)
    if (!admitted || basename(admitted) !== COMPACT_TRANSCRIPT) {
      return admitted
    }
    const full = join(dirname(admitted), FULL_TRANSCRIPT)
    // An unreadable full transcript leaves the admitted compact one.
    return (await isTranscriptFile(full).catch(() => false))
      ? ((await admitInStoreOrSlot(input.store, full)) ?? admitted)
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
      ...(geminiDir
        ? [resolveAntigravitySessionSlot(dataDir, input.sessionId, geminiDir).slotDir]
        : []),
      antigravitySessionSlotDir(dataDir, input.sessionId),
      ...(canonicalStore ? [canonicalStore] : [])
    ])
  ]
  for (const store of stores) {
    const found = await findTranscriptInStore(store, input.providerSessionId)
    if (found) {
      return found
    }
  }
  return null
}
