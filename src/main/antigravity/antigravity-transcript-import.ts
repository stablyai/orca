import { lstat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, posix, win32 } from 'node:path'
import {
  directoryTranscriptImport,
  type StructuredAgentTranscriptImport
} from '../native-chat/conversation-adoption/structured-agent-cli-conversations'
import { nativeChatScratchFolderName } from '../native-chat/conversation-files/native-chat-scratch-folder'
import { agentSessionRefusalError } from '../../shared/agent-session/failures/agent-session-wire-refusals'
import {
  agentSessionAccountHomePath,
  isLegacyAgentSessionAccountHome,
  type AgentSessionAccountHome
} from '../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { ANTIGRAVITY_ACP_HOME } from '../../shared/agent-session/lifecycle/provider-handles/antigravity-session-origin'
import { hasAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { isTranscriptFile } from '../native-chat/transcript-discovery/transcript-file-presence'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import { antigravityOrcaHomeFolder } from './antigravity-agy-orca-home'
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

export type AntigravityChatConversationStoreOptions = {
  sessionId?: string
  launchedAccountHome?: AgentSessionAccountHome
  dataDirectory?: string
}

function isAgyHome(path: string): boolean {
  return isAntigravityHostAccountHome({ variable: 'GEMINI_HOME', path })
}

function isPlatformAbsolute(candidate: string, platform: NodeJS.Platform): boolean {
  const trimmed = candidate.trim()
  if (!trimmed) {
    return false
  }
  return platform === 'win32'
    ? /^(?:[A-Za-z]:[\\/]|\\\\[^\\/]+[\\/][^\\/]+)/.test(trimmed)
    : posix.isAbsolute(trimmed)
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

function resolveCanonicalStoresForHome(
  accountHome: AgentSessionAccountHome | undefined,
  launchEnv: NodeJS.ProcessEnv,
  platform: NodeJS.Platform
): { stores: string[]; geminiDirs: string[] } {
  if (!accountHome || !isLegacyAgentSessionAccountHome(accountHome)) {
    return { stores: [], geminiDirs: [] }
  }
  const pathOps = platform === 'win32' ? win32 : posix
  const homePath = accountHome.path.trim()
  if (antigravityOrcaHomeFolder(accountHome)) {
    const store = pathOps.join(homePath, ANTIGRAVITY_ACP_HOME)
    return {
      stores: isPlatformAbsolute(store, platform) ? [store] : [],
      geminiDirs: isPlatformAbsolute(homePath, platform) ? [homePath] : []
    }
  }
  if (!isAntigravityHostAccountHome(accountHome)) {
    return {
      stores: [],
      geminiDirs: isPlatformAbsolute(homePath, platform) ? [homePath] : []
    }
  }
  const geminiDirs = [
    ...new Set(
      [
        homePath,
        ...hostHomeCandidates(launchEnv, platform).map((home) => pathOps.join(home, '.gemini'))
      ].filter((dir) => isPlatformAbsolute(dir, platform))
    )
  ]
  const stores = geminiDirs
    .map((dir) => pathOps.join(dir, AGY_CONVERSATION_FOLDER))
    .filter((store) => isPlatformAbsolute(store, platform))
  return { stores, geminiDirs }
}

function resolveSlotDirsForPlatform(
  dataDir: string,
  sessionId: string,
  geminiDirs: readonly string[],
  platform: NodeJS.Platform
): string[] {
  if (!isPlatformAbsolute(dataDir, platform)) {
    return []
  }
  if (platform === process.platform) {
    return [
      ...new Set([
        antigravitySessionSlotDir(dataDir, sessionId),
        ...geminiDirs.map((dir) => resolveAntigravitySessionSlot(dataDir, sessionId, dir).slotDir)
      ])
    ]
  }
  const pathOps = platform === 'win32' ? win32 : posix
  const desired = pathOps.normalize(
    pathOps.join(dataDir.trim(), 'agy-sessions', nativeChatScratchFolderName(sessionId))
  )
  const slots = [desired]
  for (const geminiDir of geminiDirs) {
    if (!isPlatformAbsolute(geminiDir, platform)) {
      continue
    }
    const normGemini = pathOps.normalize(geminiDir.trim())
    const rel = pathOps.relative(normGemini, desired)
    slots.push(
      !pathOps.isAbsolute(rel)
        ? desired
        : pathOps.join(normGemini, 'sessions', pathOps.basename(desired))
    )
  }
  return [...new Set(slots)]
}

/** Chat-to-terminal forks read transcripts from per-chat slots, Orca's managed homes, or the host's .gemini store. */
export function resolveAntigravityChatConversationStores(
  accountHome: AgentSessionAccountHome,
  launchEnv: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  options?: AntigravityChatConversationStoreOptions
): string[] {
  const homes = [options?.launchedAccountHome, accountHome].filter(
    (entry): entry is AgentSessionAccountHome => Boolean(entry)
  )
  const canonicalStores: string[] = []
  const geminiDirs: string[] = []
  for (const home of homes) {
    const resolved = resolveCanonicalStoresForHome(home, launchEnv, platform)
    canonicalStores.push(...resolved.stores)
    geminiDirs.push(...resolved.geminiDirs)
  }
  const dataDir =
    options?.dataDirectory ??
    (platform === process.platform && hasAppEnvironment() ? getProfileUserDataPath() : undefined)
  const slotStores =
    options?.sessionId && dataDir
      ? resolveSlotDirsForPlatform(dataDir, options.sessionId, [...new Set(geminiDirs)], platform)
      : []
  return [...new Set([...slotStores, ...canonicalStores])]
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

async function hasUncommittedSlotMigration(
  store: string,
  providerSessionId: string
): Promise<boolean> {
  if (!CONVERSATION_ID.test(providerSessionId)) {
    return false
  }
  return lstat(join(store, 'conversations', `${providerSessionId}.db.migrating`))
    .then(() => true)
    .catch(() => false)
}

/** Looks up an Antigravity chat's transcript in its per-session slot first, falling back to canonical stores. */
export async function findAntigravitySessionTranscript(input: {
  sessionId: string
  providerSessionId: string
  accountHome: AgentSessionAccountHome
  launchedAccountHome?: AgentSessionAccountHome
  launchEnv: NodeJS.ProcessEnv
  dataDirectory?: string
}): Promise<string | null> {
  const homes = [input.launchedAccountHome, input.accountHome].filter(
    (entry): entry is AgentSessionAccountHome => Boolean(entry)
  )
  const canonicalStores: string[] = []
  const geminiDirs: string[] = []
  for (const home of homes) {
    const resolved = resolveCanonicalStoresForHome(home, input.launchEnv, process.platform)
    canonicalStores.push(...resolved.stores)
    geminiDirs.push(...resolved.geminiDirs)
  }
  const primaryGeminiDir = agentSessionAccountHomePath(input.accountHome)
  if (primaryGeminiDir && isPlatformAbsolute(primaryGeminiDir, process.platform)) {
    geminiDirs.unshift(primaryGeminiDir.trim())
  }
  const dataDir =
    input.dataDirectory ?? (hasAppEnvironment() ? getProfileUserDataPath() : undefined)
  const slotStores = dataDir
    ? resolveSlotDirsForPlatform(
        dataDir,
        input.sessionId,
        [...new Set(geminiDirs)],
        process.platform
      )
    : []
  const committedSlotStores: string[] = []
  const migratingSlotStores: string[] = []
  for (const store of slotStores) {
    if (await hasUncommittedSlotMigration(store, input.providerSessionId)) {
      migratingSlotStores.push(store)
    } else {
      committedSlotStores.push(store)
    }
  }
  for (const store of new Set([
    ...committedSlotStores,
    ...canonicalStores,
    ...migratingSlotStores
  ])) {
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
