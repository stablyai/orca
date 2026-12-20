import assert from 'node:assert/strict'
import { agyHomeCanAuthWithoutGoogleLogin } from './agy-non-google-auth'
import { join, dirname, basename } from 'node:path'
import { chmod, mkdir, rm, stat, writeFile } from 'node:fs/promises'
import { agyProfileRoutingEnabled } from '../../shared/shell/launch/agents/agy-shell-function'
import { keepAgySessionKeyringFallback, KEYRING_MARKER } from './agy-credential-presence'
import { copyAgyLoginIntoAppDataDir, withPrivateDestination } from './agy-login-copy'
import { shareAntigravityInstallationId } from './antigravity-installation-id'
import { isSafeAntigravityConversationId } from './antigravity-brain-paths'
import { stageAntigravitySessionMigration as stage } from './antigravity-session-migration'
import { hasCommittedAntigravityConversationDb as committed } from './antigravity-session-slot-lookup'
import { syncCopy, type prepareAntigravitySessionStore } from './antigravity-session-store'
import { privateEntry } from './antigravity-private-file'
type Store = Parameters<typeof prepareAntigravitySessionStore>[0]
export function isSystemStore(input: Pick<Store, 'geminiDir' | 'userHome' | 'isOrcaOwnedHome'>) {
  const { isOrcaOwnedHome, geminiDir, userHome } = input
  return agyProfileRoutingEnabled() && !isOrcaOwnedHome && geminiDir === join(userHome, '.gemini')
}
// Only explicit System Default chats use the live store. Old slots and forks keep private copies.
export async function prepareDefaultStore(
  input: Store,
  slotDir: string,
  previous: string | null,
  canAdopt: (id: string) => Promise<boolean>
) {
  const { resumeNativeId: id, canonicalAppDataDir: canonical, assertCurrent } = input
  assert(id === undefined || isSafeAntigravityConversationId(id))
  const source = input.forkSlotReserved
    ? (input.sourceSlotDir ?? canonical)
    : previous && id && (await canAdopt(id)) && previous
  if (!id || (!source && !(await committed(slotDir, id)))) {
    return { slotDir: canonical }
  }
  if (source) {
    assert(await committed(source, id), 'Missing Antigravity conversation database')
    await stage(source, slotDir, id, false, input.platform ?? process.platform, assertCurrent)
    assert(await committed(slotDir, id), 'Missing Antigravity conversation database')
  }
  assertCurrent?.()
  return preparePrivateLogin(input, slotDir)
}
const mcp = 'mcp_oauth_tokens.json'
const marker = (dir: string) => join(dir, '.orca-mcp-copy')
export async function ownsMcp(dir: string) {
  const entry = agyProfileRoutingEnabled() && (await privateEntry(marker(dir)))
  return entry && entry.isFile() && entry.nlink === 1n && entry.size === 0n
}
async function stripCopy(dir: string) {
  if (await ownsMcp(dir)) {
    await rm(join(dir, mcp), { force: true })
    await rm(marker(dir))
  }
}
export async function preparePrivateLogin(
  input: Pick<Store, 'userHome' | 'canonicalAppDataDir' | 'isGoogleLogin'> & Partial<Store>,
  slot: string,
  finish?: () => ReturnType<typeof prepareAntigravitySessionStore>
) {
  const { canonicalAppDataDir: canonical, userHome, env = process.env } = input
  const platform = input.platform ?? process.platform
  await mkdir(dirname(slot), { recursive: true, mode: 0o700 })
  assert((await privateEntry(dirname(slot)))?.isDirectory())
  const { result, owner } = await withPrivateDestination(slot, prepare, stripCopy)
  try {
    input.assertCurrent?.()
    return result
  } catch (error) {
    await withPrivateDestination(slot, async (dir) => {
      const current = await stat(dir, { bigint: true })
      assert(owner.dev === current.dev && owner.ino === current.ino)
      await stripCopy(dir)
    })
    throw error
  }
  async function prepare(dir: string, check: () => Promise<void>) {
    await chmod(dir, 0o700)
    for (const name of ['conversations', 'brain']) {
      const e = await privateEntry(join(dir, name))
      assert(!e || e.isDirectory())
    }
    for (const name of ['plugin_data', 'plugin_bin', 'skills', 'mcp', 'settings.json', mcp]) {
      const path = join(dir, name)
      const e = await privateEntry(path)
      if (e?.isSymbolicLink() || (e?.isFile() && e.nlink > 1n)) {
        await rm(path)
      }
    }
    const sync = (name: string) => syncCopy(join(canonical, name), join(dir, name), platform)
    await sync('settings.json')
    await check()
    await shareAntigravityInstallationId(canonical, dir)
    const google =
      input.isGoogleLogin &&
      (canonical !== join(userHome, '.gemini', 'antigravity-cli') ||
        !(await agyHomeCanAuthWithoutGoogleLogin(userHome, env)))
    const copied = await copyAgyLoginIntoAppDataDir(dir, userHome, google, env)
    assert(copied === true, 'Cannot prepare Antigravity session login')
    await withPrivateDestination(join(dir, 'cache'), async (cache) => {
      await rm(join(cache, 'acp-auth-state.json'), { force: true })
      const path = join(cache, basename(KEYRING_MARKER))
      if (!(await keepAgySessionKeyringFallback(input, dir, path))) {
        await syncCopy(join(canonical, KEYRING_MARKER), path, platform, true)
      }
    })
    const owned = await ownsMcp(dir)
    if (owned || !(await privateEntry(join(dir, mcp)))) {
      if ((await privateEntry(join(canonical, mcp)))?.isFile()) {
        if (!owned) {
          await writeFile(marker(dir), '', { flag: 'wx', mode: 0o600 })
        }
        await sync(mcp)
      } else if (owned) {
        await stripCopy(dir)
      }
    }
    const result = (await finish?.()) ?? { slotDir: slot }
    const owner = await stat(dir, { bigint: true })
    input.assertCurrent?.()
    return { result, owner }
  }
}
