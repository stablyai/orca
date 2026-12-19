// Connects Antigravity ACP launch and fork/copy hooks to per-chat `--app-data-dir` session slots.

import {
  checkProfile,
  ensurePrivateSlot,
  isProfilePath,
  profileHome,
  profileHistorySource
} from './profiles/antigravity-profile-session'
import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs/promises'
import { join } from 'node:path'
import { resolveProviderChildEnv } from '../provider-process/provider-process-launch'
import { isLegacyAgentSessionAccountHome } from '../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { antigravityOrcaHomeFolder } from './antigravity-agy-orca-home'
import { savedChatAuthOverridesAgyHost, savedChatAuthUsesAgyLogin } from './antigravity-chat-route'
import { antigravityUserHome } from './antigravity-chat-user-skills'
import { isSafeAntigravityConversationId } from './antigravity-brain-paths'
import { hasCommittedAntigravityConversationDb } from './antigravity-session-slot-lookup'
import { stageAntigravitySessionMigration } from './antigravity-session-migration'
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
  const profile = profileHome(accountHome)
  if (profile) {
    const sessionId = 'sessionId' in input ? input.sessionId : input.sourceSessionId
    const id = 'sessionId' in input ? input.resumeNativeId : input.providerSessionId
    await checkProfile(profile, dataDirectory, userHome)
    if (id !== undefined && !isSafeAntigravityConversationId(id)) {
      throw new Error('Invalid Antigravity conversation ID')
    }
    const previous = resolveAntigravitySessionSlot(
      dataDirectory,
      sessionId,
      join(userHome, '.gemini')
    )
    const slot = resolveAntigravitySessionSlot(dataDirectory, sessionId, profile)
    const canonicalAppDataDir = antigravityCanonicalAppDataDir(profile, false)
    const sourceSlotDir =
      id && !(await hasCommittedAntigravityConversationDb(slot.slotDir, id))
        ? await profileHistorySource(
            profile,
            dataDirectory,
            userHome,
            id,
            previous.slotDir,
            assertCurrent
          )
        : canonicalAppDataDir
    return {
      userHome,
      env,
      isOrcaOwnedHome: false,
      geminiDir: profile,
      canonicalAppDataDir,
      isGoogleLogin: true,
      clearOverrideAuthState: true,
      sourceSlotDir,
      moveSource: false
    }
  }
  const isOrcaOwnedHome = Boolean(accountHome && antigravityOrcaHomeFolder(accountHome))
  const geminiDir =
    isOrcaOwnedHome && accountHome && isLegacyAgentSessionAccountHome(accountHome)
      ? accountHome.path
      : join(userHome, '.gemini')
  return {
    userHome,
    env: resolveProviderChildEnv({ env }, process.env),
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
  const plat = input.platform ?? process.platform
  const canonical = antigravityCanonicalAppDataDir(input.geminiDir, input.isOrcaOwnedHome)
  const parentSlot = resolveAntigravitySessionSlot(
    input.dataDirectory,
    input.sourceSessionId,
    input.geminiDir
  ).slotDir
  const parentHasDb =
    isSafeAntigravityConversationId(input.providerSessionId) &&
    (await hasCommittedAntigravityConversationDb(parentSlot, input.providerSessionId))
  const slotSessionId = input.targetSessionId ?? `copy-${randomUUID()}`
  const { appDataArg, slotDir } = resolveAntigravitySessionSlot(
    input.dataDirectory,
    slotSessionId,
    input.geminiDir
  )
  const existedBefore = Boolean(
    input.targetSessionId &&
    (await fs
      .lstat(slotDir)
      .then(() => true)
      .catch(() => false))
  )
  if (isProfilePath(input.geminiDir)) {
    if (slotDir === parentSlot) {
      throw new Error('Antigravity fork requires a separate slot')
    }
    await ensurePrivateSlot(slotDir)
  }
  const existingConvFiles = existedBefore
    ? await fs
        .readdir(join(slotDir, 'conversations'))
        .then((names) => new Set(names))
        .catch(() => null)
    : null
  let finalized = false
  const removeParentCopy = async () => {
    if (!isSafeAntigravityConversationId(input.providerSessionId)) {
      return
    }
    const base = join(slotDir, 'conversations', `${input.providerSessionId}.db`)
    await Promise.all([
      ...['', '-wal', '-shm', '-journal', '.migrating'].map((s) =>
        fs.rm(`${base}${s}`, { force: true }).catch(() => undefined)
      ),
      fs
        .rm(join(slotDir, 'brain', input.providerSessionId), { recursive: true, force: true })
        .catch(() => undefined)
    ])
  }
  const cleanup = async () => {
    if (!input.targetSessionId) {
      await fs.rm(slotDir, { recursive: true, force: true }).catch(() => undefined)
      return
    }
    if (finalized) {
      return
    }
    if (!existedBefore) {
      await fs.rm(slotDir, { recursive: true, force: true }).catch(() => undefined)
      return
    }
    await removeParentCopy()
    if (!existingConvFiles) {
      return
    }
    const currentFiles = await fs.readdir(join(slotDir, 'conversations')).catch(() => [])
    await Promise.all(
      currentFiles
        .filter((name) => !existingConvFiles.has(name))
        .map((name) =>
          fs.rm(join(slotDir, 'conversations', name), { force: true }).catch(() => undefined)
        )
    )
  }
  try {
    await prepareAntigravitySessionStore({
      dataDirectory: input.dataDirectory,
      sessionId: slotSessionId,
      geminiDir: input.geminiDir,
      canonicalAppDataDir: canonical,
      isOrcaOwnedHome: input.isOrcaOwnedHome,
      userHome: input.userHome,
      env: input.env,
      isGoogleLogin: input.isGoogleLogin,
      clearOverrideAuthState: input.clearOverrideAuthState,
      resumeNativeId: input.providerSessionId,
      sourceSlotDir: parentHasDb ? parentSlot : (input.sourceSlotDir ?? canonical),
      moveSource: false,
      assertCurrent: input.assertCurrent,
      platform: plat
    })
  } catch (error) {
    await cleanup().catch(() => undefined)
    throw error
  }
  return {
    args: sessionSlotArgs(input.geminiDir, appDataArg),
    slotDir,
    finalize: async (copiedSessionId: string) => {
      if (input.targetSessionId) {
        await removeParentCopy()
        finalized = true
        return
      }
      await fs.mkdir(join(canonical, 'conversations'), { recursive: true, mode: 0o700 })
      await stageAntigravitySessionMigration(
        slotDir,
        canonical,
        copiedSessionId,
        false,
        plat,
        input.assertCurrent
      )
      finalized = true
    },
    cleanup
  }
}

export const ANTIGRAVITY_SESSION_STORE_HOOKS: Pick<
  AcpLaunchSpec,
  'prepareSessionStore' | 'prepareCopyStore'
> = {
  prepareSessionStore: async (input) => {
    const { sessionId, dataDirectory, resumeNativeId, assertCurrent } = input
    const ctx = await resolveAgyStoreContext(input)
    const { appDataArg } = resolveAntigravitySessionSlot(dataDirectory, sessionId, ctx.geminiDir)
    const { commitMigration, discardMigration } = await prepareAntigravitySessionStore({
      ...ctx,
      dataDirectory,
      sessionId,
      resumeNativeId,
      assertCurrent
    })
    return {
      args: sessionSlotArgs(ctx.geminiDir, appDataArg),
      commitMigration,
      discardMigration
    }
  },
  prepareCopyStore: async (input) =>
    prepareAntigravityCopySlot({ ...input, ...(await resolveAgyStoreContext(input)) })
}
