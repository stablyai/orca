import { mkdir, readlink, symlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, relative } from 'node:path'
import { lstatIfPresent } from '../../filesystem/merged-directory-link'
import {
  AGY_HOST_SELECTION,
  privateAntigravityAccountsEnabled
} from '../accounts/agy-account-selection'
import { getAntigravityAccountService } from '../accounts/native-account-host'
import { agyHomeCanAuthWithoutGoogleLogin } from '../login/agy-non-google-auth'
import { envHasGeminiApiKey } from '../chat/antigravity-chat-credential'
import { antigravityProfileAppDataDir } from './antigravity-profile-paths'

export async function linkTerminalFiles(profile: string, home = homedir()) {
  const app = antigravityProfileAppDataDir(profile)
  const shared = join(home, '.gemini', 'antigravity-cli')
  const link = async (name: string, kind: 'directory' | 'seed' | 'existing' | 'file') => {
    const source = join(shared, name)
    const destination = join(app, name)
    const current = await lstatIfPresent(destination)
    if (current) {
      // Older agy replaces settings.json when it saves a preference. Keep that account's edits.
      if (current.isFile() && kind !== 'directory' && current.nlink === 1n) {
        return
      }
      if (current.isSymbolicLink() && (await readlink(destination)) === source) {
        return
      }
      throw new Error('Unexpected Antigravity profile entry.')
    }
    if (kind === 'directory') {
      await mkdir(source, { recursive: true, mode: 0o700 })
    } else if (kind === 'seed') {
      await writeFile(source, '{}\n', { flag: 'wx', mode: 0o600 }).catch(
        (error: NodeJS.ErrnoException) => {
          if (error.code !== 'EEXIST') {
            throw error
          }
        }
      )
    } else if (kind === 'existing' && !(await lstatIfPresent(source))?.isFile()) {
      return
    }
    await symlink(source, destination)
  }
  for (const name of ['conversations', 'brain']) {
    await link(name, 'directory')
  }
  for (const name of ['settings.json', 'mcp_oauth_tokens.json']) {
    await link(name, 'seed')
  }
  for (const name of ['keybindings.json', 'history.jsonl']) {
    await link(name, 'file')
  }
  const cache = join(app, 'cache')
  await mkdir(cache, { recursive: true, mode: 0o700 })
  if (!(await lstatIfPresent(cache))?.isDirectory()) {
    throw new Error('Unexpected Antigravity cache.')
  }
  await link('cache/onboarding.json', 'existing')
}

export async function terminalProfile(env: NodeJS.ProcessEnv) {
  if (!privateAntigravityAccountsEnabled() || envHasGeminiApiKey(env)) {
    return null
  }
  const key = await AGY_HOST_SELECTION.atLaunch()
  const revision = AGY_HOST_SELECTION.selectionRevision()
  if (!key || (await agyHomeCanAuthWithoutGoogleLogin(homedir(), env))) {
    return null
  }
  const service = await getAntigravityAccountService({ runtime: 'host' })
  const profile = await service.prepareProfile(key, 'terminal')
  const appData = relative(join(homedir(), '.gemini'), antigravityProfileAppDataDir(profile))
  return { key, revision, appData }
}

export async function typedAgyProfile(home: string, paneKey?: string) {
  if (home !== homedir()) {
    return null
  }
  const { agyTerminalIsForeign } = await import('../credentials/agy-terminal-authority')
  if (paneKey && (await agyTerminalIsForeign(paneKey))) {
    return null
  }
  return (await terminalProfile({}))?.appData ?? null
}
