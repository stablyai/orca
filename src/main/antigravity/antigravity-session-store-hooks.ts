// Connects Antigravity ACP launch and fork/copy hooks to per-chat `--app-data-dir` session slots.

import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs/promises'
import { join, resolve } from 'node:path'
import {
  isLegacyAgentSessionAccountHome,
  type AgentSessionAccountHome
} from '../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AntigravityChatAuthConfig } from '../../shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { antigravityOrcaHomeFolder } from './antigravity-agy-orca-home'
import { savedChatAuthOverridesAgyHost, savedChatAuthUsesAgyLogin } from './antigravity-chat-route'
import { antigravityUserHome } from './antigravity-chat-user-skills'
import { isSafeAntigravityConversationId } from './antigravity-brain-paths'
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

function resolveAgyStoreContext(
  accountHome: AgentSessionAccountHome | undefined,
  env: Readonly<Record<string, string>>,
  antigravityChatAuth?: AntigravityChatAuthConfig
) {
  const userHome = antigravityUserHome(env)
  const isOrcaOwnedHome = Boolean(accountHome && antigravityOrcaHomeFolder(accountHome))
  const geminiDir =
    isOrcaOwnedHome && accountHome && isLegacyAgentSessionAccountHome(accountHome)
      ? accountHome.path
      : join(userHome, '.gemini')
  return {
    userHome,
    isOrcaOwnedHome,
    geminiDir,
    canonicalAppDataDir: antigravityCanonicalAppDataDir(geminiDir, isOrcaOwnedHome),
    isGoogleLogin: !antigravityChatAuth || savedChatAuthUsesAgyLogin(antigravityChatAuth),
    clearOverrideAuthState: !isOrcaOwnedHome && !savedChatAuthOverridesAgyHost(antigravityChatAuth)
  }
}

type TargetSlotCoordination = {
  inFlight: number
  provisionedByCopy: boolean
  existingConvFiles: Set<string> | null
  finalizedConvIds: Set<string>
}

const targetSlotCoordinations = new Map<string, TargetSlotCoordination>()

function retainsFinalizedConversationFile(
  name: string,
  finalizedIds: ReadonlySet<string>
): boolean {
  for (const id of finalizedIds) {
    if (name === `${id}.db` || name.startsWith(`${id}.db-`) || name === `${id}.db.migrating`) {
      return true
    }
  }
  return false
}

const fileExists = (path: string) =>
  fs
    .lstat(path)
    .then((st) => st.isFile())
    .catch(() => false)

/** Stages a conversation copy or chat fork into an isolated slot without touching a live parent slot. */
export async function prepareAntigravityCopySlot(input: {
  dataDirectory: string
  sourceSessionId: string
  targetSessionId?: string
  providerSessionId: string
  geminiDir: string
  isOrcaOwnedHome: boolean
  userHome: string
  isGoogleLogin: boolean
  clearOverrideAuthState: boolean
  assertCurrent?: () => void
  platform?: NodeJS.Platform
}): Promise<{
  args: string[]
  slotDir: string
  finalize: (copiedSessionId: string) => Promise<void>
  discard?: () => Promise<void>
  cleanup: () => Promise<void>
}> {
  const plat = input.platform ?? process.platform
  const canonical = antigravityCanonicalAppDataDir(input.geminiDir, input.isOrcaOwnedHome)
  const parentSlot = resolveAntigravitySessionSlot(
    input.dataDirectory,
    input.sourceSessionId,
    input.geminiDir
  ).slotDir
  const parentDbPath = join(parentSlot, 'conversations', `${input.providerSessionId}.db`)
  const parentHasDb =
    isSafeAntigravityConversationId(input.providerSessionId) &&
    (await fileExists(parentDbPath)) &&
    !(await fileExists(`${parentDbPath}.migrating`))
  const slotSessionId = input.targetSessionId ?? `copy-${randomUUID()}`
  const { appDataArg, slotDir } = resolveAntigravitySessionSlot(
    input.dataDirectory,
    slotSessionId,
    input.geminiDir
  )
  const slotKey = resolve(slotDir)
  let coordination = input.targetSessionId ? targetSlotCoordinations.get(slotKey) : undefined
  if (input.targetSessionId) {
    if (!coordination) {
      const existed = await fs
        .lstat(slotDir)
        .then(() => true)
        .catch(() => false)
      const existingConvFiles = existed
        ? await fs
            .readdir(join(slotDir, 'conversations'))
            .then((names) => new Set(names))
            .catch(() => null)
        : null
      coordination = {
        inFlight: 1,
        provisionedByCopy: !existed,
        existingConvFiles,
        finalizedConvIds: new Set()
      }
      targetSlotCoordinations.set(slotKey, coordination)
    } else {
      coordination.inFlight += 1
    }
  }
  let finalized = false
  let finalizedConvId: string | null = null
  let releasedInFlight = false
  const releaseInFlight = () => {
    if (coordination && !releasedInFlight) {
      releasedInFlight = true
      coordination.inFlight = Math.max(0, coordination.inFlight - 1)
    }
  }
  const maybeRetireCoordination = async () => {
    if (!coordination || coordination.inFlight > 0) {
      return
    }
    const remaining = await fs.readdir(join(slotDir, 'conversations')).catch(() => [])
    if (coordination.provisionedByCopy && remaining.length === 0) {
      targetSlotCoordinations.delete(slotKey)
      await fs.rm(slotDir, { recursive: true, force: true }).catch(() => undefined)
    } else if (coordination.finalizedConvIds.size === 0) {
      targetSlotCoordinations.delete(slotKey)
    }
  }
  const removeConversationFiles = async (convId: string) => {
    if (!isSafeAntigravityConversationId(convId)) {
      return
    }
    const base = join(slotDir, 'conversations', `${convId}.db`)
    await Promise.all([
      ...['', '-wal', '-shm', '-journal', '.migrating'].map((s) =>
        fs.rm(`${base}${s}`, { force: true }).catch(() => undefined)
      ),
      fs.rm(join(slotDir, 'brain', convId), { recursive: true, force: true }).catch(() => undefined)
    ])
  }
  const cleanup = async () => {
    if (!input.targetSessionId) {
      await fs.rm(slotDir, { recursive: true, force: true }).catch(() => undefined)
      return
    }
    releaseInFlight()
    if (finalized) {
      if (coordination && coordination.inFlight === 0) {
        await removeConversationFiles(input.providerSessionId)
      }
      return
    }
    if (!coordination || coordination.inFlight > 0) {
      return
    }
    await removeConversationFiles(input.providerSessionId)
    const currentFiles = await fs.readdir(join(slotDir, 'conversations')).catch(() => [])
    await Promise.all(
      currentFiles
        .filter(
          (name) =>
            !coordination.existingConvFiles?.has(name) &&
            !retainsFinalizedConversationFile(name, coordination.finalizedConvIds)
        )
        .map((name) =>
          fs.rm(join(slotDir, 'conversations', name), { force: true }).catch(() => undefined)
        )
    )
    await maybeRetireCoordination()
  }
  try {
    await prepareAntigravitySessionStore({
      dataDirectory: input.dataDirectory,
      sessionId: slotSessionId,
      geminiDir: input.geminiDir,
      canonicalAppDataDir: canonical,
      isOrcaOwnedHome: input.isOrcaOwnedHome,
      userHome: input.userHome,
      isGoogleLogin: input.isGoogleLogin,
      clearOverrideAuthState: input.clearOverrideAuthState,
      resumeNativeId: input.providerSessionId,
      sourceSlotDir: parentHasDb ? parentSlot : canonical,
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
      if (!isSafeAntigravityConversationId(copiedSessionId)) {
        throw new Error('Antigravity returned an unsafe copied conversation identity.')
      }
      if (input.targetSessionId) {
        if (!(await fileExists(join(slotDir, 'conversations', `${copiedSessionId}.db`)))) {
          throw new Error('Antigravity did not save the copied conversation in its session slot.')
        }
        coordination?.finalizedConvIds.add(copiedSessionId)
        finalizedConvId = copiedSessionId
        finalized = true
        if (!coordination || coordination.inFlight <= 1) {
          await removeConversationFiles(input.providerSessionId)
        }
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
    ...(input.targetSessionId
      ? {
          discard: async () => {
            releaseInFlight()
            const convToDiscard = finalizedConvId
            finalizedConvId = null
            finalized = false
            if (convToDiscard) {
              coordination?.finalizedConvIds.delete(convToDiscard)
              await removeConversationFiles(convToDiscard)
            }
            if (!coordination || coordination.inFlight === 0) {
              await removeConversationFiles(input.providerSessionId)
              await maybeRetireCoordination()
            }
          }
        }
      : {}),
    cleanup
  }
}

export const ANTIGRAVITY_SESSION_STORE_HOOKS: Pick<
  AcpLaunchSpec,
  'prepareSessionStore' | 'prepareCopyStore'
> = {
  prepareSessionStore: async ({
    sessionId,
    dataDirectory,
    accountHome,
    env,
    antigravityChatAuth,
    resumeNativeId,
    assertCurrent
  }) => {
    const ctx = resolveAgyStoreContext(accountHome, env, antigravityChatAuth)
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
  prepareCopyStore: ({ accountHome, env, antigravityChatAuth, ...rest }) =>
    prepareAntigravityCopySlot({
      ...resolveAgyStoreContext(accountHome, env, antigravityChatAuth),
      ...rest
    })
}
