import { homedir } from 'node:os'
import { posix, win32 } from 'node:path'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import { resolveAbsoluteDirOverride } from '../../shared/file-access/absolute-dir-override'
import {
  openLocalRegularFile,
  readLocalFileBounded
} from '../filesystem/local-file-io/local-regular-file-read'
import { readDshLaunchArgsSelection } from './dsh-acp-user-launch-args'

export const MAX_DSH_PATCH_BYTES = 256 * 1024
const MAX_DSH_YAML_ALIASES = 25

type PatchReadResult = { ok: true; rows: readonly unknown[] } | { ok: false }
type DisabledState = 'enabled' | 'disabled' | 'unknown'
type ResolvedPatchRow = { matched: boolean; disabled: DisabledState; config: unknown }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readEnvValue(
  env: Readonly<Record<string, string | undefined>>,
  name: string,
  platform: NodeJS.Platform
): string | undefined {
  if (env[name] !== undefined) {
    return env[name]
  }
  if (platform !== 'win32') {
    return undefined
  }
  const upper = name.toUpperCase()
  for (const [key, value] of Object.entries(env)) {
    if (key.toUpperCase() === upper) {
      return value
    }
  }
  return undefined
}

function resolveUserHome(
  env: Readonly<Record<string, string | undefined>>,
  homePath: string | undefined,
  platform: NodeJS.Platform
): string {
  const explicit = homePath?.trim()
  if (explicit) {
    return explicit
  }
  if (platform === 'win32') {
    const profile = readEnvValue(env, 'USERPROFILE', platform)?.trim()
    if (profile) {
      return profile
    }
    const drive = readEnvValue(env, 'HOMEDRIVE', platform)?.trim()
    const path = readEnvValue(env, 'HOMEPATH', platform)?.trim()
    return drive && path ? `${drive}${path}` : homedir()
  }
  return readEnvValue(env, 'HOME', platform)?.trim() || homedir()
}

export function resolveDshHomeForEnv(
  env: Readonly<Record<string, string | undefined>>,
  homePath?: string,
  platform: NodeJS.Platform = process.platform
): string {
  const pathApi = platform === 'win32' ? win32 : posix
  const fallback = pathApi.join(resolveUserHome(env, homePath, platform), '.dsh')
  return resolveAbsoluteDirOverride(readEnvValue(env, 'DSH_HOME', platform), fallback, platform)
}

async function readPatchRows(filePath: string): Promise<PatchReadResult> {
  let opened: Awaited<ReturnType<typeof openLocalRegularFile>>
  try {
    opened = await openLocalRegularFile(filePath)
  } catch (error) {
    return isDefinitiveAbsence(error) ? { ok: true, rows: [] } : { ok: false }
  }
  let text: string
  try {
    if (opened.stats.size > MAX_DSH_PATCH_BYTES) {
      return { ok: false }
    }
    const buffer = await readLocalFileBounded(opened.handle, MAX_DSH_PATCH_BYTES, opened.stats.size)
    text = buffer.toString('utf8')
  } catch {
    return { ok: false }
  } finally {
    await opened.handle.close().catch(() => undefined)
  }
  if (!text.trim()) {
    return { ok: true, rows: [] }
  }
  try {
    const { parse: parseYaml } = await import('yaml')
    // `error` still throws on syntax errors while silencing `!!js` unresolved-tag warnings.
    const parsed: unknown = parseYaml(text, {
      logLevel: 'error',
      maxAliasCount: MAX_DSH_YAML_ALIASES
    })
    if (parsed == null) {
      return { ok: true, rows: [] }
    }
    return Array.isArray(parsed) ? { ok: true, rows: parsed } : { ok: false }
  } catch {
    return { ok: false }
  }
}

function flattenPatchRows(rows: readonly unknown[]): Record<string, unknown>[] {
  const flattened: Record<string, unknown>[] = []
  for (const entry of rows) {
    if (!isRecord(entry)) {
      continue
    }
    if (Array.isArray(entry.insert)) {
      for (const inserted of entry.insert) {
        if (isRecord(inserted)) {
          flattened.push(inserted)
        }
      }
    } else {
      flattened.push(entry)
    }
  }
  return flattened
}

function resolvePatchRow(rows: readonly unknown[], id: string): ResolvedPatchRow {
  let matched = false
  let config: unknown
  let disabled: DisabledState = 'enabled'
  for (const row of flattenPatchRows(rows)) {
    if (row.id !== id) {
      continue
    }
    matched = true
    if ('config' in row) {
      config = row.config
    }
    if ('disabled' in row) {
      disabled =
        row.disabled === false || row.disabled == null
          ? 'enabled'
          : row.disabled === true
            ? 'disabled'
            : 'unknown'
    }
  }
  return { matched, disabled, config }
}

function nonEmptyString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function routeFromConfig(config: unknown): string | undefined {
  if (!isRecord(config)) {
    return undefined
  }
  const provider = nonEmptyString(config.provider)
  const model = nonEmptyString(config.model)
  return provider && model ? JSON.stringify([provider, model]) : undefined
}

function hasRouteField(config: unknown): boolean {
  return (
    isRecord(config) && Boolean(nonEmptyString(config.provider) || nonEmptyString(config.model))
  )
}

/** DSH Desktop's signed-in `agent-default-model`, which `dsh --profile acp` ignores (0.2.2). */
export async function readDshConfiguredModel(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform = process.platform,
  launchArgs?: readonly string[]
): Promise<string | undefined> {
  const pathApi = platform === 'win32' ? win32 : posix
  const home = resolveDshHomeForEnv(env, undefined, platform)
  const { profile, patches } = readDshLaunchArgsSelection(launchArgs)
  const [global, selectedProfile, desktop, ...extraPatches] = await Promise.all([
    readPatchRows(pathApi.join(home, 'cordis.patch.yml')),
    readPatchRows(pathApi.join(home, 'profiles', profile, 'cordis.patch.yml')),
    profile === 'acp'
      ? readPatchRows(pathApi.join(home, 'profiles', 'desktop', 'cordis.patch.yml'))
      : Promise.resolve<PatchReadResult>({ ok: true, rows: [] }),
    ...patches.map((patchPath) => readPatchRows(patchPath))
  ])
  // Never fall back to Desktop's default when an active patch exists but could not be read.
  if (!global.ok || !selectedProfile.ok) {
    return undefined
  }
  // DSH applies the profile patch, then the home patch, then `--patch` overlays in argv order.
  const activeRows: unknown[] = [...selectedProfile.rows, ...global.rows]
  for (const patch of extraPatches) {
    if (!patch.ok) {
      return undefined
    }
    activeRows.push(...patch.rows)
  }
  // DSH already starts on an explicit `acp` route (fail closed when its disabled state is dynamic).
  const acpRoute = resolvePatchRow(activeRows, 'acp')
  if (acpRoute.matched && acpRoute.disabled !== 'disabled' && hasRouteField(acpRoute.config)) {
    return undefined
  }
  const activeDefault = resolvePatchRow(activeRows, 'agent-default-model')
  if (activeDefault.matched) {
    return activeDefault.disabled === 'enabled' ? routeFromConfig(activeDefault.config) : undefined
  }
  if (profile !== 'acp' || !desktop.ok) {
    return undefined
  }
  const desktopDefault = resolvePatchRow(desktop.rows, 'agent-default-model')
  return desktopDefault.disabled === 'enabled' ? routeFromConfig(desktopDefault.config) : undefined
}
