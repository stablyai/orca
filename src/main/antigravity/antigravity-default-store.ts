import { join, dirname } from 'node:path'
import { chmod, mkdir, rm, writeFile } from 'node:fs/promises'
import { agyProfileRoutingEnabled } from '../../shared/shell/launch/agents/agy-shell-function'
import { keepAgySessionKeyringFallback, KEYRING_MARKER } from './agy-credential-presence'
import { copyAgyLoginIntoAppDataDir, withPrivateDestination } from './agy-login-copy'
import { shareAntigravityInstallationId } from './antigravity-installation-id'
import { isSafeAntigravityConversationId } from './antigravity-brain-paths'
import { stageAntigravitySessionMigration as stage } from './antigravity-session-migration'
import {
  findAntigravitySlotForConversation,
  isAntigravityConversationOwnedOrUnknown,
  hasCommittedAntigravityConversationDb as committed
} from './antigravity-session-slot-lookup'
import { syncCopy, type prepareAntigravitySessionStore } from './antigravity-session-store'
import { privateEntry } from './antigravity-private-file'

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
  if (source) {
    await stage(source, slotDir, id, false, input.platform ?? process.platform, assertCurrent)
    if (!(await committed(slotDir, id))) {
      throw new Error('Missing Antigravity conversation database')
    }
  }
  assertCurrent?.()
  await preparePrivateLogin(input, slotDir)
  return { slotDir }
}

export async function preparePrivateLogin(
  input: Pick<Store, 'userHome' | 'env' | 'canonicalAppDataDir' | 'isGoogleLogin' | 'platform'>,
  slot: string
) {
  const { canonicalAppDataDir: canonical, userHome, env, isGoogleLogin } = input
  const platform = input.platform ?? process.platform
  await mkdir(dirname(slot), { recursive: true, mode: 0o700 })
  if (!(await privateEntry(dirname(slot)))?.isDirectory()) {
    throw new Error('Unsafe Antigravity slots')
  }
  await withPrivateDestination(slot, async (dir, check) => {
    const mcp = 'mcp_oauth_tokens.json'
    const marker = join(dir, '.orca-mcp-copy')
    const owned = !!(await privateEntry(marker))
    try {
      await chmod(dir, 0o700)
      for (const name of ['cache', 'conversations', 'brain']) {
        const e = await privateEntry(join(dir, name))
        if (e && !e.isDirectory()) {
          throw new Error('Unsafe Antigravity slot')
        }
      }
      for (const name of ['plugin_data', 'plugin_bin', 'skills', 'mcp', 'settings.json', mcp]) {
        const path = join(dir, name)
        const e = await privateEntry(path)
        if (e?.isSymbolicLink() || (e?.isFile() && e.nlink > 1n)) {
          await rm(path)
        }
      }
      await rm(join(dir, 'cache', 'acp-auth-state.json'), { force: true })
      await syncCopy(join(canonical, 'settings.json'), join(dir, 'settings.json'), platform)
      await check()
      await shareAntigravityInstallationId(canonical, dir)
      if ((await copyAgyLoginIntoAppDataDir(dir, userHome, isGoogleLogin, env)) !== true) {
        throw new Error('Cannot prepare Antigravity session login')
      }
      if (!(await keepAgySessionKeyringFallback(input, dir))) {
        await syncCopy(join(canonical, KEYRING_MARKER), join(dir, KEYRING_MARKER), platform, true)
      }
      if (owned || !(await privateEntry(join(dir, mcp)))) {
        const source = await privateEntry(join(canonical, mcp))
        if (!owned && source?.isFile()) {
          await writeFile(marker, '', { flag: 'wx', mode: 0o600 })
        }
        if (source?.isFile()) {
          await syncCopy(join(canonical, mcp), join(dir, mcp), platform)
        } else if (owned) {
          await rm(join(dir, mcp), { force: true })
          await rm(marker)
        }
      }
    } catch (error) {
      if (await privateEntry(marker)) {
        await rm(join(dir, mcp), { force: true })
        await rm(marker)
      }
      throw error
    }
  })
}
