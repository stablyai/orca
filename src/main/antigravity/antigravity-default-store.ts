import { KEYRING_FALLBACK_FUTURE_SKEW_MS } from './native-credential-backend'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import { agyHomeCanAuthWithoutGoogleLogin, stagedNonGoogle } from './agy-non-google-auth'
import { envSelectsAgyAdcAuth, envValue } from './antigravity-chat-credential'
import { openPinnedSubdirectory, readBoundedUserFile } from './antigravity-orca-home-config-sync'
import { parseJsonWithoutByteOrderMark } from '../../shared/text/byte-order-mark'
import { join, dirname, basename } from 'node:path'
import { agyProfileRoutingEnabled } from '../../shared/shell/launch/agents/agy-shell-function'
import { keepAgySessionKeyringFallback, KEYRING_MARKER } from './agy-credential-presence'
import { copyAgyLoginIntoAppDataDir, withPrivateDestination } from './agy-login-copy'
import { shareAntigravityInstallationId } from './antigravity-installation-id'
import * as fs from 'node:fs/promises'
import type { prepareAntigravitySessionStore } from './antigravity-session-store'
import { privateEntry } from './antigravity-private-file'
import { linkMcpLogin } from './profiles/agy-mcp-login'
type Store = Parameters<typeof prepareAntigravitySessionStore>[0]
export function isLiveStore(input: Pick<Store, 'geminiDir' | 'userHome' | 'isOrcaOwnedHome'>) {
  const { isOrcaOwnedHome, geminiDir, userHome } = input
  return agyProfileRoutingEnabled() && !isOrcaOwnedHome && geminiDir === join(userHome, '.gemini')
}
const mcp = 'mcp_oauth_tokens.json'
const marker = (dir: string) => join(dir, '.orca-mcp-copy')
export async function ownsMcp(dir: string) {
  const entry = agyProfileRoutingEnabled() && (await privateEntry(marker(dir)))
  return entry && entry.isFile() && entry.nlink === 1n && entry.size === 0n
}
async function stripCopy(dir: string) {
  if (await ownsMcp(dir)) {
    await fs.rm(join(dir, mcp), { force: true })
    await fs.rm(marker(dir))
  }
}
export async function prepareLogin(
  input: Pick<Store, 'userHome' | 'canonicalAppDataDir' | 'isGoogleLogin'> & Partial<Store>,
  slot: string,
  finish?: () => ReturnType<typeof prepareAntigravitySessionStore>
) {
  const { canonicalAppDataDir: canonical, userHome, env = process.env } = input
  const platform = input.platform ?? process.platform
  await fs.mkdir(dirname(slot), { recursive: true, mode: 0o700 })
  assert((await privateEntry(dirname(slot)))?.isDirectory())
  const { result, owner } = await withPrivateDestination(slot, prepare, stripCopy)
  try {
    input.assertCurrent?.()
    return result
  } catch (error) {
    await withPrivateDestination(slot, async (dir) => {
      const current = await fs.stat(dir, { bigint: true })
      assert(owner.dev === current.dev && owner.ino === current.ino)
      await stripCopy(dir)
    })
    throw error
  }
  async function prepare(dir: string, check: () => Promise<void>) {
    await fs.chmod(dir, 0o700)
    for (const name of ['conversations', 'brain']) {
      const e = await privateEntry(join(dir, name))
      assert(!e || e.isDirectory())
    }
    for (const name of ['plugin_data', 'plugin_bin', 'skills', 'mcp', 'settings.json', mcp]) {
      const path = join(dir, name)
      const e = await privateEntry(path)
      if (e?.isSymbolicLink() || (e?.isFile() && e.nlink > 1n)) {
        await fs.rm(path)
      }
    }
    const sync = (name: string) => syncCopy(join(canonical, name), join(dir, name), platform)
    await sync('settings.json')
    await check()
    await shareAntigravityInstallationId(canonical, dir)
    const google =
      input.isGoogleLogin &&
      (canonical === join(userHome, '.gemini', 'antigravity-cli')
        ? !(await agyHomeCanAuthWithoutGoogleLogin(userHome, env))
        : input.isOrcaOwnedHome
          ? !(await orcaHomeCanAuthWithoutGoogle(canonical, dir, env, platform))
          : true)
    const copied = await copyAgyLoginIntoAppDataDir(dir, userHome, google, env)
    assert(copied === true, 'Cannot prepare Antigravity session login')
    await withPrivateDestination(join(dir, 'cache'), async (cache) => {
      await fs.rm(join(cache, 'acp-auth-state.json'), { force: true })
      const path = join(cache, basename(KEYRING_MARKER))
      if (!(await keepAgySessionKeyringFallback(input, dir, path))) {
        await syncCopy(join(canonical, KEYRING_MARKER), path, platform, true)
      }
    })
    const owned = await ownsMcp(dir)
    if (platform !== 'win32' && process.platform !== 'win32') {
      if (owned) {
        await stripCopy(dir)
      }
      if (!(await privateEntry(join(dir, mcp)))) {
        await linkMcpLogin(userHome, dir, check)
      }
    } else if (owned || !(await privateEntry(join(dir, mcp)))) {
      if ((await privateEntry(join(canonical, mcp)))?.isFile()) {
        if (!owned) {
          await fs.writeFile(marker(dir), '', { flag: 'wx', mode: 0o600 })
        }
        await sync(mcp)
      } else if (owned) {
        await stripCopy(dir)
      }
    }
    const result = (await finish?.()) ?? { slotDir: slot }
    const owner = await fs.stat(dir, { bigint: true })
    input.assertCurrent?.()
    return { result, owner }
  }
}
export const hasCode = (e: unknown, ...c: readonly string[]) =>
  typeof e === 'object' && e !== null && 'code' in e && c.includes(String(e.code))
function isBusinessSettings(bytes: Buffer | null): boolean {
  if (!bytes) {
    return false
  }
  try {
    const parsed: unknown = parseJsonWithoutByteOrderMark(bytes.toString('utf8'))
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return false
    }
    const auth = 'auth' in parsed ? parsed.auth : undefined
    const type = typeof auth === 'object' && auth !== null && 'type' in auth ? auth.type : undefined
    return typeof type === 'string' && type.trim() === 'oauth-business'
  } catch {
    return false
  }
}
async function orcaHomeCanAuthWithoutGoogle(
  canonical: string,
  slotDir: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform
): Promise<boolean> {
  const settingsBytes = await readBoundedUserFile(join(slotDir, 'settings.json'))
  if (isBusinessSettings(settingsBytes)) {
    return false
  }
  if (
    envValue(env, 'AGY_LLM_GATEWAY_URL', platform)?.trim() ||
    envSelectsAgyAdcAuth(env, platform)
  ) {
    return true
  }
  const pinned = await statSafe(
    openPinnedSubdirectory(dirname(canonical), ['config'], {
      create: false,
      rejectLinks: true
    })
  )
  let configBytes: Buffer | null = null
  if (pinned) {
    try {
      configBytes = await readBoundedUserFile(join(pinned.dirPath, 'config.json'))
    } finally {
      await pinned.close()
    }
  }
  return stagedNonGoogle(env, settingsBytes ?? undefined, configBytes ?? undefined)
}
export const statSafe = <T>(p: Promise<T>): Promise<T | null> =>
  p.catch((e: unknown) => (hasCode(e, 'ENOENT', 'ENOTDIR') ? null : Promise.reject(e)))
export async function syncCopy(src: string, dst: string, plat: NodeJS.Platform, keepTime = false) {
  const st = await statSafe(keepTime ? fs.lstat(src) : fs.stat(src))
  if (!st?.isFile() || (keepTime && Date.now() - st.mtimeMs < -KEYRING_FALLBACK_FUTURE_SKEW_MS)) {
    return fs.rm(dst, { force: true })
  }
  const cur = await statSafe(fs.lstat(dst))
  if (cur?.isFile() && cur.size === st.size && Math.trunc(cur.mtimeMs) === Math.trunc(st.mtimeMs)) {
    return
  }
  await fs.mkdir(dirname(dst), { recursive: true, mode: 0o700 })
  const tmp = `${dst}.${process.pid}-${randomUUID()}.tmp`
  try {
    await fs.copyFile(src, tmp, fs.constants.COPYFILE_EXCL)
    if (!keepTime && plat !== 'win32') {
      await fs.chmod(tmp, 0o600)
    }
    await fs.utimes(tmp, st.atimeMs / 1000, st.mtimeMs / 1000)
    await fs.rename(tmp, dst)
  } catch (e) {
    await fs.rm(tmp, { force: true }).catch(() => undefined)
    throw e
  }
}
