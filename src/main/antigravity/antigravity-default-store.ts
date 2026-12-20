import { join, dirname, basename } from 'node:path'
import { mkdir, rm } from 'node:fs/promises'
import { agyProfileRoutingEnabled } from '../../shared/shell/launch/agents/agy-shell-function'
import { copyAgyLoginIntoAppDataDir } from './agy-login-copy'
import { shareAntigravityInstallationId } from './antigravity-installation-id'
import { isSafeAntigravityConversationId } from './antigravity-brain-paths'
import { stageAntigravitySessionMigration } from './antigravity-session-migration'
import {
  findAntigravitySlotForConversation,
  isAntigravityConversationOwnedOrUnknown,
  hasCommittedAntigravityConversationDb as committed
} from './antigravity-session-slot-lookup'
import type { prepareAntigravitySessionStore } from './antigravity-session-store'
import { privateEntry } from './antigravity-private-file'
import { syncBoundedUserFile } from './antigravity-orca-home-config-sync'

type Store = Parameters<typeof prepareAntigravitySessionStore>[0]

export function isSystemStore(input: Pick<Store, 'geminiDir' | 'userHome' | 'isOrcaOwnedHome'>) {
  return (
    agyProfileRoutingEnabled() &&
    !input.isOrcaOwnedHome &&
    input.geminiDir === join(input.userHome, '.gemini')
  )
}

// Only explicit System Default chats use the live store. Old slots and forks keep private copies.
export async function prepareDefaultStore(input: Store, slotDir: string) {
  const { resumeNativeId: id, canonicalAppDataDir: canonical, assertCurrent } = input
  assertCurrent?.()
  if (id !== undefined && !isSafeAntigravityConversationId(id)) {
    throw new Error('Invalid Antigravity conversation ID')
  }
  if (!id) {
    return { slotDir: canonical }
  }
  let source = input.forkSlotReserved ? (input.sourceSlotDir ?? canonical) : undefined
  if (!source && !(await committed(slotDir, id))) {
    if (await committed(canonical, id)) {
      return { slotDir: canonical }
    }
    // A copy made before its destination chat existed has no matching session key yet.
    const owned =
      input.isConversationOwnedByOtherChat ??
      ((key: string) =>
        isAntigravityConversationOwnedOrUnknown(key, input.dataDirectory, input.sessionId))
    const previous =
      !(await owned(id)) &&
      (await findAntigravitySlotForConversation(input.dataDirectory, id, {
        userHome: input.userHome,
        platform: input.platform,
        excludeSlotDir: slotDir,
        assertCurrent
      }))
    if (!previous || (await owned(id))) {
      return { slotDir: canonical }
    }
    source = previous
  }
  for (const path of [
    dirname(slotDir),
    slotDir,
    join(slotDir, 'conversations'),
    join(slotDir, 'cache')
  ]) {
    const entry = await privateEntry(path)
    if (entry && !entry.isDirectory()) {
      throw new Error('Unsafe Antigravity session directory')
    }
  }
  if (source) {
    if (!(await committed(source, id))) {
      throw new Error('Missing Antigravity conversation source')
    }
    await stageAntigravitySessionMigration(
      source,
      slotDir,
      id,
      false,
      input.platform ?? process.platform,
      assertCurrent
    )
    if (!(await committed(slotDir, id))) {
      throw new Error('Missing Antigravity conversation database')
    }
  }
  assertCurrent?.()
  await mkdir(join(slotDir, 'cache'), { recursive: true, mode: 0o700 })
  await rm(join(slotDir, 'cache', 'acp-auth-state.json'), { force: true })
  for (const name of ['settings.json', 'mcp_oauth_tokens.json']) {
    const destination = join(slotDir, name)
    const entry = await privateEntry(destination)
    if (entry?.isSymbolicLink() || (entry?.isFile() && entry.nlink > 1n)) {
      await rm(destination)
    }
    await syncBoundedUserFile(
      dirname(slotDir),
      basename(slotDir),
      name,
      join(canonical, name),
      assertCurrent
    )
  }
  await shareAntigravityInstallationId(canonical, slotDir)
  const copied = await copyAgyLoginIntoAppDataDir(
    slotDir,
    input.userHome,
    input.isGoogleLogin,
    input.env
  )
  if (copied !== true) {
    throw new Error('Cannot prepare Antigravity session login')
  }
  return { slotDir }
}
