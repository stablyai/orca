import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import {
  chmod,
  lstat,
  mkdir,
  readFile,
  readlink,
  rename,
  rm,
  stat,
  symlink,
  unlink,
  writeFile
} from 'node:fs/promises'
import { parse, type ParseError } from 'jsonc-parser'
import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import {
  ENDPOINT_PROFILE_ID_PATTERN,
  type EndpointProfile
} from '../../shared/endpoint-profiles/endpoint-profile-types'
import { isPlainObject } from '../agent-hooks/installation/configuration/hooks-json-read'
import { qwenTrustConfigDir } from '../qwen-code/qwen-config-dir'

const PROVIDER_ID = 'orca-endpoint-profile'
const SHARED_FOLDERS = ['memory', 'skills', 'agents', 'commands'] as const

export function endpointProfileQwenHomesRoot(): string {
  return join(getAppEnvironment().getPath('userData'), 'endpoint-profile-qwen-homes')
}

/** The profile's own folder, strictly inside the managed root; an id that is not an Orca-generated one never names a path. */
function managedHomeDir(profileId: string): string {
  const root = resolve(endpointProfileQwenHomesRoot())
  const dir = resolve(root, profileId)
  if (!ENDPOINT_PROFILE_ID_PATTERN.test(profileId) || !dir.startsWith(`${root}${sep}`)) {
    throw new Error('Not a managed endpoint profile folder')
  }
  return dir
}

/** Serializes preparation and cleanup of one profile's folder, so a stale preparation cannot restore a key a deselection just removed. */
const homeLocks = new Map<string, Promise<unknown>>()
const homeGenerations = new Map<string, number>()

function withHomeLock<T>(profileId: string, work: () => Promise<T>): Promise<T> {
  const run = (homeLocks.get(profileId) ?? Promise.resolve()).then(work, work)
  const tail = run.catch(() => undefined)
  homeLocks.set(profileId, tail)
  void tail.then(() => {
    if (homeLocks.get(profileId) === tail) {
      homeLocks.delete(profileId)
    }
  })
  return run
}

/** Read before deciding to prepare; `prepareQwenEndpointProfileHome` then refuses to write if a clear happened since. */
export function qwenEndpointProfileHomeGeneration(profileId: string): number {
  return homeGenerations.get(profileId) ?? 0
}

function objectOf(value: unknown): Record<string, unknown> {
  return isPlainObject(value) ? value : {}
}

/** The person's own settings with only Orca's provider, model, auth type and trusted folders replaced or added. */
export function mergeQwenEndpointProfileSettings(
  own: Record<string, unknown>,
  profile: Pick<EndpointProfile, 'baseUrl' | 'apiKey'> & { models: readonly string[] },
  modelName: string,
  trustedDirectories: readonly string[]
): Record<string, unknown> {
  const permissions = objectOf(own.permissions)
  const trusted = [
    ...new Set([
      ...(Array.isArray(permissions.trustDirectories) ? permissions.trustDirectories : []),
      ...trustedDirectories
    ])
  ]
  const auth = objectOf(objectOf(own.security).auth)
  return {
    ...own,
    providers: {
      ...objectOf(own.providers),
      [PROVIDER_ID]: {
        protocol: 'openai',
        baseUrl: profile.baseUrl,
        apiKey: profile.apiKey,
        models: profile.models.map((model) => ({ model }))
      }
    },
    model: { ...objectOf(own.model), name: `${PROVIDER_ID}/${modelName}` },
    security: { ...objectOf(own.security), auth: { ...auth, selectedType: 'openai' } },
    ...(trusted.length > 0 ? { permissions: { ...permissions, trustDirectories: trusted } } : {})
  }
}

async function readJsonc(path: string): Promise<Record<string, unknown>> {
  try {
    const errors: ParseError[] = []
    const value: unknown = parse((await readFile(path, 'utf8')).replace(/^\uFEFF/, ''), errors)
    return errors.length === 0 ? objectOf(value) : {}
  } catch {
    return {}
  }
}

/** Qwen's usual config folder, never the managed folder an Orca terminal passed down to its children. */
function ownConfigDir(root: string, env: Record<string, string | undefined>): string {
  const own = { ...env }
  for (const name of ['QWEN_CONFIG_DIR', 'QWEN_HOME'] as const) {
    if (own[name]?.startsWith(`${root}${sep}`)) {
      own[name] = undefined
    }
  }
  return qwenTrustConfigDir(own, homedir())
}

async function linkSharedFolders(managedDir: string, ownDir: string): Promise<void> {
  for (const name of SHARED_FOLDERS) {
    const target = join(ownDir, name)
    const link = join(managedDir, name)
    try {
      const existing = await lstat(link).catch(() => null)
      if (existing && !existing.isSymbolicLink()) {
        continue
      }
      const hasTarget = (await stat(target).catch(() => null))?.isDirectory() === true
      if (existing) {
        // A link left by an earlier launch that read another config folder must not mix its folders with these settings.
        if (hasTarget && (await readlink(link).catch(() => null)) === target) {
          continue
        }
        await unlink(link)
      }
      if (hasTarget) {
        await symlink(target, link, process.platform === 'win32' ? 'junction' : 'dir')
      }
    } catch {
      // Sharing is best effort; Qwen then starts with an empty folder.
    }
  }
}

/** Writes the profile's Qwen config folder and returns it for QWEN_CONFIG_DIR. The key sits in its 0600 settings.json, as Codex's auth.json does in a managed CODEX_HOME. */
export async function prepareQwenEndpointProfileHome(
  profile: EndpointProfile,
  env: Record<string, string | undefined> = process.env,
  generation: number = qwenEndpointProfileHomeGeneration(profile.id)
): Promise<string | { notice: string }> {
  const models = profile.models ?? []
  const modelName = profile.defaultModel ?? models[0]
  if (!modelName) {
    return { notice: `Test "${profile.label}" first so Orca knows its models.` }
  }
  const root = endpointProfileQwenHomesRoot()
  const dir = managedHomeDir(profile.id)
  return withHomeLock(profile.id, () =>
    writeHome(profile, env, generation, { root, dir, models, modelName })
  )
}

async function writeHome(
  profile: EndpointProfile,
  env: Record<string, string | undefined>,
  generation: number,
  {
    root,
    dir,
    models,
    modelName
  }: { root: string; dir: string; models: string[]; modelName: string }
): Promise<string | { notice: string }> {
  await mkdir(dir, { recursive: true, mode: 0o700 })
  await chmod(dir, 0o700).catch(() => undefined)
  const ownDir = ownConfigDir(root, env)
  const target = join(dir, 'settings.json')
  // Qwen and Orca's trust writer add trusted folders here; keep them across regeneration.
  const trustedBefore = objectOf((await readJsonc(target)).permissions).trustDirectories
  const previousTrusted = Array.isArray(trustedBefore)
    ? trustedBefore.filter((entry): entry is string => typeof entry === 'string')
    : []
  const merged = mergeQwenEndpointProfileSettings(
    await readJsonc(join(ownDir, 'settings.json')),
    { baseUrl: profile.baseUrl, apiKey: profile.apiKey, models },
    modelName,
    previousTrusted
  )
  const temporary = join(dir, `.settings-${randomUUID()}.tmp`)
  try {
    await writeFile(temporary, `${JSON.stringify(merged, null, 2)}\n`, { mode: 0o600, flag: 'wx' })
    await chmod(temporary, 0o600).catch(() => undefined)
    if (qwenEndpointProfileHomeGeneration(profile.id) !== generation) {
      return { notice: 'The endpoint profile was deselected while its folder was prepared.' }
    }
    await rename(temporary, target)
  } finally {
    await rm(temporary, { force: true })
  }
  await linkSharedFolders(dir, ownDir)
  return dir
}

/** Removes the key from disk; with `profileGone`, the whole folder after unlinking shared folders so the person's own are never followed. */
export async function clearQwenEndpointProfileHome(
  profileId: string,
  options: { profileGone: boolean }
): Promise<void> {
  const dir = managedHomeDir(profileId)
  homeGenerations.set(profileId, qwenEndpointProfileHomeGeneration(profileId) + 1)
  await withHomeLock(profileId, () => clearHome(dir, options))
}

async function clearHome(dir: string, options: { profileGone: boolean }): Promise<void> {
  await rm(join(dir, 'settings.json'), { force: true }).catch(() => undefined)
  if (!options.profileGone) {
    return
  }
  for (const name of SHARED_FOLDERS) {
    const link = join(dir, name)
    if ((await lstat(link).catch(() => null))?.isSymbolicLink()) {
      await unlink(link).catch(() => undefined)
    }
  }
  await rm(dir, { recursive: true, force: true }).catch(() => undefined)
}
