import { createHash } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join } from 'node:path'
import {
  ZCODE_PLAN_SITE_BASE_URLS,
  type ZcodePlanSite
} from '#shared/agent-accounts/usage-credentials/zcode-plan-sites'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { readNodeFileWithinLimit } from '#shared/file-content/node-bounded-file-reader'
import { readEnvironmentVariable } from '#shared/shell/launch/environment-overlay'
import type { StructuredAgentCommandSettings } from '../../../native-chat/agent-launch/structured-agent-command-resolution'
import {
  localZcodeCredentialHost,
  readZcodeV2PlanCredential
} from '../../zcode-v2-plan-credentials'
import { readZcodePlanApiKey } from '../../zcode-plan-api-key-store'
import { writableZcodeCatalogPath } from './zcode-writable-catalog'
import type { ZcodeAppServerConnection } from '../../app-server/zcode-app-server-connection-types'
import {
  ZcodeAppServerRequestError,
  ZcodeAppServerTimeoutError
} from '../../app-server/zcode-app-server-errors'
import {
  asJsonRecord as asRecord,
  readNonEmptyString as readString
} from '../../app-server/zcode-json-record'
import {
  resolveZcodeCli,
  type ResolvedZcodeRuntime,
  zcodeRuntimeEntry
} from '../launch/zcode-runtime-resolution'

type ZcodePlanCredentials = {
  apiKey: string
  site: ZcodePlanSite
  providerId: string
  appVersion?: string
}

async function readZcodeChatCredentials(
  env: Record<string, string>,
  runtime: ResolvedZcodeRuntime,
  preferredSite?: ZcodePlanSite,
  usageOnly?: boolean
): Promise<ZcodePlanCredentials | null> {
  // Usage-only mode skips Orca's saved key so ZCode behaves as if no Orca key were saved.
  let apiKey = usageOnly ? null : await readZcodePlanApiKey()
  let site = preferredSite ?? 'zai'
  if (!apiKey) {
    // Standalone CLI owns sign-in; Desktop's bundled runtime leaves account:* providers unentitled without host auth, so it keeps its v2 fallback.
    if (runtime.kind === 'standalone-cli') {
      return null
    }
    const host = localZcodeCredentialHost()
    const v2 = readZcodeV2PlanCredential({
      ...host,
      home: env.HOME?.trim() || env.USERPROFILE?.trim() || host.home,
      env
    })
    if (v2.status !== 'ok') {
      return null
    }
    apiKey = v2.apiKey
    site = v2.baseUrl === ZCODE_PLAN_SITE_BASE_URLS.bigmodel ? 'bigmodel' : 'zai'
  }
  return {
    apiKey,
    site,
    providerId: `account:${site}-individual-coding-plan`,
    appVersion: runtime.appVersion
  }
}

// ZCode binds the account snapshot to the catalog revision and its absolute path.
async function readCatalog(path: string) {
  const { buffer } = await readNodeFileWithinLimit(path, 4 * 1024 * 1024, {
    regularFileOnly: true
  })
  const revision = asRecord(JSON.parse(buffer.toString('utf8')))?.revision
  if (typeof revision !== 'number' || !Number.isSafeInteger(revision)) {
    throw new Error('Invalid ZCode built-in model catalog revision.')
  }
  const sourceKey = createHash('sha256').update(path).digest('hex')
  return { path, contents: buffer, revision: `zcode-builtin:${revision}:${sourceKey}` }
}

async function builtinCatalog(runtime: ResolvedZcodeRuntime) {
  const entry = zcodeRuntimeEntry(runtime)
  if (!isAbsolute(entry)) {
    return null
  }
  const dir = dirname(await realpath(entry))
  const candidates = runtime.bundlePath
    ? [join(dir, '..', 'config', 'provider', 'zcode-builtin.json')]
    : [
        join(dir, '..', 'vendor', 'provider', 'zcode-builtin.json'),
        join(dir, 'node_modules', 'zcode-app-cli', 'vendor', 'provider', 'zcode-builtin.json')
      ]
  candidates.push(join(dir, 'provider', 'zcode-builtin.json'))
  for (const path of candidates) {
    try {
      return await readCatalog(path)
    } catch (error) {
      if (!isDefinitiveAbsence(error)) {
        throw error
      }
    }
  }
  return null
}

/** ZCode Desktop's own program looks for its catalog in other folders and exits without it. */
async function overriddenDesktopCatalog(runtime: ResolvedZcodeRuntime) {
  const entry = zcodeRuntimeEntry(runtime)
  if (!isAbsolute(entry)) {
    return null
  }
  try {
    const program = await realpath(entry)
    return basename(program) === 'zcode.cjs'
      ? await readCatalog(join(dirname(program), '..', 'config', 'provider', 'zcode-builtin.json'))
      : null
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  }
}

async function resolveCatalog(
  env: Record<string, string>,
  runtime: ResolvedZcodeRuntime,
  settings: StructuredAgentCommandSettings,
  hasCredentials: boolean
) {
  // Only the user's ZCode settings may override the catalog, never an inherited desktop setting.
  const explicit = readEnvironmentVariable(
    settings.agentDefaultEnv?.zcode ?? {},
    'ZCODE_BUILTIN_PROVIDER_CONFIG_FILE'
  )?.trim()
  if (explicit) {
    if (!isAbsolute(explicit)) {
      throw new Error('ZCODE_BUILTIN_PROVIDER_CONFIG_FILE must be an absolute path.')
    }
    return readCatalog(explicit)
  }
  const overridden = Boolean(settings.agentCmdOverrides?.zcode?.trim())
  if (!hasCredentials && runtime.kind === 'standalone-cli') {
    return overridden ? withWritableCatalog(env, await overriddenDesktopCatalog(runtime)) : null
  }
  const catalog =
    (await builtinCatalog(runtime)) ?? (overridden ? await overriddenDesktopCatalog(runtime) : null)
  if (catalog || !overridden) {
    return withWritableCatalog(env, catalog)
  }
  // A wrapper can delegate to the CLI on PATH. Keep launching the wrapper.
  const cli = await resolveZcodeCli(env)
  return cli.command === runtime.command
    ? null
    : withWritableCatalog(env, await builtinCatalog(cli))
}

async function withWritableCatalog(
  env: Record<string, string>,
  catalog: Awaited<ReturnType<typeof readCatalog>> | null
) {
  if (!catalog) {
    return null
  }
  const path = await writableZcodeCatalogPath(catalog, env)
  return path === catalog.path ? catalog : readCatalog(path)
}

export type ZcodeAccount = {
  credentials: () => ZcodePlanCredentials
  push: (
    connection: Pick<ZcodeAppServerConnection, 'request'>,
    signal?: AbortSignal
  ) => Promise<void>
}

export async function prepareZcodeAccount(
  env: Record<string, string>,
  runtime: ResolvedZcodeRuntime,
  settings: StructuredAgentCommandSettings
): Promise<{ account?: ZcodeAccount; env: Record<string, string> }> {
  const credentials = await readZcodeChatCredentials(
    env,
    runtime,
    settings.zcodePlanSite,
    settings.zcodePlanKeyUsageOnly === true
  )
  const catalog = await resolveCatalog(env, runtime, settings, credentials !== null)
  if (!catalog) {
    if (credentials) {
      throw new Error(
        "Orca couldn't locate ZCode's built-in model catalog. Set ZCODE_BUILTIN_PROVIDER_CONFIG_FILE in ZCode's environment settings to the absolute path of zcode-builtin.json."
      )
    }
    return { env: {} }
  }
  const home =
    env.ZCODE_DATA_BASE_DIR?.trim() || env.HOME?.trim() || env.USERPROFILE?.trim() || homedir()
  const providerEnv = {
    ZCODE_BUILTIN_PROVIDER_CONFIG_FILE: catalog.path,
    ZCODE_PERSONAL_PROVIDER_CONFIG_FILE:
      env.ZCODE_PERSONAL_PROVIDER_CONFIG_FILE?.trim() ||
      join(home, '.zcode', 'v2', 'provider_config.json')
  }
  if (!credentials) {
    return { env: providerEnv }
  }
  const { providerId } = credentials
  return {
    env: { ...providerEnv, ZCODE_APP_SERVER_AUTH_MODE: 'host' },
    account: {
      credentials: () => credentials,
      push: async (connection, signal) => {
        try {
          await connection.request(
            'provider/updateAccountConfig',
            {
              revision: `orca-${Date.now()}`,
              basedOnZCodeBuiltinRevision: catalog.revision,
              providers: { [providerId]: { access: { type: 'zhipu-account', entitled: true } } },
              states: { [providerId]: { availability: 'available', entitled: true, current: true } }
            },
            { timeoutMs: 10_000, signal }
          )
        } catch (error) {
          // A standalone CLI may keep its own sign-in and refuse this, so the session can still open.
          if (
            runtime.kind !== 'standalone-cli' ||
            !(
              error instanceof ZcodeAppServerRequestError ||
              error instanceof ZcodeAppServerTimeoutError
            )
          ) {
            throw error
          }
        }
      }
    }
  }
}

type ZcodeRuntimeHeadersResult = {
  response: Record<string, unknown>
  routedModel?: { providerId: string; modelId: string }
}

export function buildZcodeProviderRuntimeHeadersReply(
  params: unknown,
  account?: ZcodeAccount
): ZcodeRuntimeHeadersResult {
  const record = asRecord(params)
  const selection = asRecord(record?.modelSelection)
  const credentials = account?.credentials()
  const modelId = readString(selection?.modelId)
  const access = asRecord(record?.accountAccess)
  if (
    !credentials ||
    !modelId ||
    record?.providerId !== credentials.providerId ||
    selection?.providerId !== credentials.providerId ||
    (record.accountAccess !== undefined &&
      (access?.type !== 'zhipu-account' ||
        access.accountType !== credentials.site ||
        access.mode !== 'individual-coding-plan' ||
        access.entitled !== true))
  ) {
    return {
      response: {
        headersApplied: false,
        errorMessage: 'No matching ZCode Coding Plan credentials available in Orca'
      }
    }
  }
  const headers = {
    Authorization: `Bearer ${credentials.apiKey}`,
    'x-api-key': credentials.apiKey,
    ...(credentials.appVersion ? { 'User-Agent': `ZCode/${credentials.appVersion}` } : {})
  }
  return {
    routedModel: { providerId: credentials.providerId, modelId },
    response: { headersApplied: true, requestAuth: { headers, apiKey: credentials.apiKey } }
  }
}
