import { forceFileStorage, hostEnv } from './agy-discovery-home'
import { removeAgyLoginFromAppDataDir } from './agy-login-copy'
import { isSystemStore } from './antigravity-default-store'
import { agyProfileRoutingEnabled } from '../../shared/shell/launch/agents/agy-shell-function'
// Connects Antigravity ACP launch and fork/copy hooks to per-chat `--app-data-dir` session slots.

import * as profiles from './profiles/antigravity-profile-session'
import * as paths from '../ai-vault/scanners/antigravity/session-scanner-antigravity-paths'
import { ANTIGRAVITY_TRANSCRIPT_IMPORT as transcripts } from './antigravity-transcript-import'
import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs/promises'
import { basename, dirname, join, relative } from 'node:path'
import { resolveProviderChildEnv } from '../provider-process/provider-process-launch'
import { isLegacyAgentSessionAccountHome } from '../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { antigravityOrcaHomeFolder } from './antigravity-agy-orca-home'
import { savedChatAuthOverridesAgyHost, savedChatAuthUsesAgyLogin } from './antigravity-chat-route'
import { antigravityUserHome } from './antigravity-chat-user-skills'
import { isSafeAntigravityConversationId } from './antigravity-brain-paths'
import { profileDirectoryIdentity } from './profiles/antigravity-profile-paths'
import { lstatIfPresent } from '../filesystem/merged-directory-link'
import {
  withAntigravitySlotTurn,
  hasCommittedAntigravityConversationDb as committed
} from './antigravity-session-slot-lookup'
import {
  collectChildBrainIds,
  removeStagedMigrationFiles,
  stageAntigravitySessionMigration as stage
} from './antigravity-session-migration'
import {
  antigravityCanonicalAppDataDir,
  prepareAntigravitySessionStore,
  resolveAntigravitySessionSlot
} from './antigravity-session-store'

// agy joins `--app-data-dir` beneath `--gemini-dir`, which otherwise follows the child's HOME
// (an `agy` wrapper may change it), so the slot's base is always passed explicitly.
const sessionSlotArgs = (geminiDir: string, appDataArg: string) => [
  '--gemini-dir',
  geminiDir,
  '--app-data-dir',
  appDataArg
]

type StoreInput = Parameters<NonNullable<AcpLaunchSpec['prepareSessionStore']>>[0]
type CopyInput = Parameters<NonNullable<AcpLaunchSpec['prepareCopyStore']>>[0]

async function resolveAgyStoreContext(input: StoreInput | CopyInput) {
  const { dataDirectory, assertCurrent, accountHome, env, antigravityChatAuth } = input
  const userHome = antigravityUserHome(env)
  const profile = profiles.profileHome(accountHome)
  if (profile) {
    const sessionId = 'sessionId' in input ? input.sessionId : input.sourceSessionId
    const id = 'sessionId' in input ? input.resumeNativeId : input.providerSessionId
    await profiles.checkProfile(profile, dataDirectory, userHome)
    if (id !== undefined && !isSafeAntigravityConversationId(id)) {
      throw new Error('Invalid Antigravity conversation ID')
    }
    const slotFor = (home: string) =>
      resolveAntigravitySessionSlot(dataDirectory, sessionId, home).slotDir
    const store = antigravityCanonicalAppDataDir(profile, false)
    let sourceSlotDir = store
    if (id && !(await committed(slotFor(profile), id))) {
      const transcriptPath = 'sessionId' in input && input.adoptedTranscript
      if (transcriptPath) {
        const path = await transcripts.admitTranscriptPath({ store, transcriptPath })
        const source = path && paths.antigravityHomeDirFromTranscriptPath(path)
        if (
          !path ||
          !source ||
          paths.antigravityConversationIdFromTranscriptPath(path) !== id ||
          !(await committed(source, id))
        ) {
          throw new Error('Missing adopted Antigravity history')
        }
        sourceSlotDir = source
      } else {
        sourceSlotDir = await profiles.profileHistorySource(
          profile,
          dataDirectory,
          userHome,
          id,
          slotFor(join(userHome, '.gemini')),
          assertCurrent
        )
      }
    }
    return {
      userHome,
      env,
      isOrcaOwnedHome: false,
      geminiDir: profile,
      canonicalAppDataDir: store,
      isGoogleLogin: true,
      clearOverrideAuthState: true,
      sourceSlotDir
    }
  }
  const isOrcaOwnedHome = Boolean(accountHome && antigravityOrcaHomeFolder(accountHome))
  const geminiDir =
    isOrcaOwnedHome && accountHome && isLegacyAgentSessionAccountHome(accountHome)
      ? accountHome.path
      : join(userHome, '.gemini')
  const pin =
    accountHome && isLegacyAgentSessionAccountHome(accountHome) ? accountHome.path : geminiDir
  if (agyProfileRoutingEnabled() && !isOrcaOwnedHome && relative(geminiDir, pin)) {
    if (relative(await fs.realpath(geminiDir), await fs.realpath(pin))) {
      throw new Error('Antigravity home mismatch')
    }
  }
  return {
    userHome,
    env: resolveProviderChildEnv({ env: hostEnv(env) }, process.env),
    isOrcaOwnedHome,
    geminiDir,
    canonicalAppDataDir: antigravityCanonicalAppDataDir(geminiDir, isOrcaOwnedHome),
    isGoogleLogin: !antigravityChatAuth || savedChatAuthUsesAgyLogin(antigravityChatAuth),
    clearOverrideAuthState: !isOrcaOwnedHome && !savedChatAuthOverridesAgyHost(antigravityChatAuth)
  }
}

/** Stages a conversation copy or chat fork into an isolated slot without touching a live parent slot. */
export async function prepareAntigravityCopySlot(input: {
  dataDirectory: string
  sourceSessionId: string
  sourceSlotDir?: string
  targetSessionId?: string
  providerSessionId: string
  geminiDir: string
  isOrcaOwnedHome: boolean
  userHome: string
  env?: NodeJS.ProcessEnv
  isGoogleLogin: boolean
  clearOverrideAuthState: boolean
  assertCurrent?: () => void
  platform?: NodeJS.Platform
}): Promise<{
  args: string[]
  slotDir: string
  finalize: (copiedSessionId: string) => Promise<void>
  cleanup: () => Promise<void>
}> {
  const parent = input.providerSessionId
  const plat = input.platform ?? process.platform
  const canonical = antigravityCanonicalAppDataDir(input.geminiDir, input.isOrcaOwnedHome)
  const parentSlot = resolveAntigravitySessionSlot(
    input.dataDirectory,
    input.sourceSessionId,
    input.geminiDir
  ).slotDir
  const slotSessionId = input.targetSessionId ?? `copy-${randomUUID()}`
  const { appDataArg, slotDir } = resolveAntigravitySessionSlot(
    input.dataDirectory,
    slotSessionId,
    input.geminiDir
  )
  if (!isSafeAntigravityConversationId(input.providerSessionId) || slotDir === parentSlot) {
    throw new Error('Antigravity fork requires a separate slot')
  }
  const privateFork = isSystemStore(input)
  const acquired = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const turn = withAntigravitySlotTurn(slotDir, async () => {
    acquired.resolve()
    await release.promise
  })
  await acquired.promise
  let owner: string | undefined
  let finalized = false
  let closed = false
  const assertOwner = async () => {
    if (closed || owner !== (await profileDirectoryIdentity(slotDir))) {
      throw new Error('Antigravity fork slot changed')
    }
  }
  const dispose = async () => {
    try {
      if (owner && !finalized) {
        await assertOwner()
        await fs.rm(slotDir, { recursive: true, force: true })
      }
    } finally {
      closed = true
      release.resolve()
      await turn
    }
  }
  let disposing: Promise<void> | undefined
  const cleanup = () => (disposing ??= dispose())
  try {
    await fs.mkdir(dirname(slotDir), { recursive: true, mode: 0o700 })
    if (agyProfileRoutingEnabled() && !(await fs.lstat(dirname(slotDir))).isDirectory()) {
      throw new Error('Unsafe Antigravity fork destination')
    }
    if (profiles.isProfilePath(input.geminiDir)) {
      await profileDirectoryIdentity(dirname(slotDir))
    }
    await fs.mkdir(slotDir, { mode: 0o700 })
    owner = await profileDirectoryIdentity(slotDir)
    const parentHasDb = await committed(parentSlot, parent)
    await prepareAntigravitySessionStore({
      ...input,
      forkSlotReserved: true,
      sessionId: slotSessionId,
      canonicalAppDataDir: canonical,
      resumeNativeId: input.providerSessionId,
      sourceSlotDir: parentHasDb ? parentSlot : (input.sourceSlotDir ?? canonical),
      moveSource: false,
      platform: plat
    })
  } catch (error) {
    await cleanup().catch(() => undefined)
    throw error
  }
  return {
    args: sessionSlotArgs(input.geminiDir, appDataArg),
    slotDir,
    finalize: async (childId: string) => {
      await assertOwner()
      if (
        !isSafeAntigravityConversationId(childId) ||
        childId === parent ||
        !(await committed(slotDir, childId))
      ) {
        throw new Error('Missing Antigravity fork database')
      }
      if (input.targetSessionId || privateFork) {
        for (const name of ['brain', 'conversations']) {
          if (!(await fs.lstat(join(slotDir, name))).isDirectory()) {
            throw new Error('Unsafe Antigravity fork destination')
          }
        }
        const db = (id: string) => lstatIfPresent(join(slotDir, 'conversations', `${id}.db`))
        const [original, child] = await Promise.all([db(parent), db(childId)])
        if (original && original.dev === child?.dev && original.ino === child.ino) {
          throw new Error('Aliased Antigravity fork')
        }
        await removeStagedMigrationFiles(slotDir, parent, [parent])
        if (!(await committed(slotDir, childId))) {
          throw new Error('Missing Antigravity fork database')
        }
        if (privateFork) {
          await removeAgyLoginFromAppDataDir(slotDir, input.userHome)
          await fs.rm(join(slotDir, 'mcp_oauth_tokens.json'), { force: true })
          await fs.rm(join(slotDir, '.orca-mcp-copy'), { force: true })
        }
        finalized = true
        return
      }
      await withAntigravitySlotTurn(canonical, async () => {
        if (
          (await lstatIfPresent(join(canonical, 'conversations', `${childId}.db`))) ||
          (await lstatIfPresent(join(canonical, 'brain', childId)))
        ) {
          throw new Error('Antigravity fork already exists')
        }
        const brain = join(slotDir, 'brain')
        const children = await collectChildBrainIds(brain, childId)
        for (const id of children) {
          if (
            !(await fs.lstat(join(brain, id))).isDirectory() ||
            (await lstatIfPresent(join(canonical, 'brain', id)))
          ) {
            throw new Error('Unsafe Antigravity child history')
          }
        }
        await stage(slotDir, canonical, childId, false, plat, input.assertCurrent, children)
        if (!(await committed(canonical, childId))) {
          throw new Error('Missing Antigravity fork database')
        }
      })
    },
    cleanup
  }
}

export const ANTIGRAVITY_SESSION_STORE_HOOKS: Pick<
  AcpLaunchSpec,
  'prepareSessionStore' | 'prepareCopyStore'
> = {
  prepareSessionStore: async (input) => {
    const { sessionId, dataDirectory } = input
    const ctx = await resolveAgyStoreContext(input)
    const { appDataArg } = resolveAntigravitySessionSlot(dataDirectory, sessionId, ctx.geminiDir)
    const store = await prepareAntigravitySessionStore({ ...input, ...ctx })
    const { slotDir, commitMigration, discardMigration } = store
    const live = slotDir === ctx.canonicalAppDataDir
    if (isSystemStore(ctx) && !live) {
      forceFileStorage(input.env)
    }
    return {
      args: sessionSlotArgs(ctx.geminiDir, live ? basename(slotDir) : appDataArg),
      commitMigration,
      discardMigration
    }
  },
  prepareCopyStore: async (input) => {
    const ctx = await resolveAgyStoreContext(input)
    if (isSystemStore(ctx) || ctx.isOrcaOwnedHome) {
      forceFileStorage(input.env)
    }
    return prepareAntigravityCopySlot({ ...input, ...ctx })
  }
}
