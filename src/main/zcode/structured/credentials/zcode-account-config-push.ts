import { homedir, platform, userInfo } from 'node:os'
import { readZcodeV2PlanCredential } from '../../zcode-v2-plan-credentials'
import { readZcodePlanApiKey } from '../../zcode-plan-api-key-store'
import { ZCODE_PLAN_SITE_BASE_URLS } from '#shared/agent-accounts/usage-credentials/zcode-plan-sites'
import type { ZcodeAppServerConnection } from '../../app-server/zcode-app-server-connection-types'
import { isZcodeAccountConfigUnavailable } from '../../app-server/zcode-app-server-errors'
import {
  asJsonRecord as asRecord,
  readNonEmptyString as readString
} from '../../app-server/zcode-json-record'

export type ZcodePlanCredentials = {
  apiKey: string
  baseUrl: string
  site: 'zai' | 'bigmodel'
  providerId: string
  appVersion?: string
}

export async function readZcodeChatCredentials(
  env: Readonly<Record<string, string | undefined>>,
  options: { preferredSite?: 'zai' | 'bigmodel'; appVersion?: string } = {}
): Promise<ZcodePlanCredentials | null> {
  let username = 'unknown'
  try {
    username = userInfo().username
  } catch {
    // sandboxed hosts
  }
  const v2 = readZcodeV2PlanCredential({
    home: env.HOME?.trim() || env.USERPROFILE?.trim() || homedir(),
    platform: platform(),
    username,
    env
  })
  if (v2.status === 'ok') {
    const site: 'zai' | 'bigmodel' = v2.baseUrl.includes('bigmodel.cn') ? 'bigmodel' : 'zai'
    return {
      apiKey: v2.apiKey,
      baseUrl: v2.baseUrl,
      site,
      providerId:
        site === 'bigmodel'
          ? 'account:bigmodel-individual-coding-plan'
          : 'account:zai-individual-coding-plan',
      ...(options.appVersion ? { appVersion: options.appVersion } : {})
    }
  }

  let storedKey: string | null = null
  try {
    storedKey = await readZcodePlanApiKey()
  } catch {
    storedKey = null
  }
  if (!storedKey) {
    return null
  }
  const site = options.preferredSite ?? 'zai'
  return {
    apiKey: storedKey,
    baseUrl: ZCODE_PLAN_SITE_BASE_URLS[site],
    site,
    providerId:
      site === 'bigmodel'
        ? 'account:bigmodel-individual-coding-plan'
        : 'account:zai-individual-coding-plan',
    ...(options.appVersion ? { appVersion: options.appVersion } : {})
  }
}

export async function pushZcodeAccountConfig(
  connection: Pick<ZcodeAppServerConnection, 'request'>,
  credentials: ZcodePlanCredentials | null,
  signal?: AbortSignal
): Promise<'pushed' | 'unsupported' | 'skipped'> {
  if (!credentials) {
    return 'skipped'
  }
  const otherProviderId =
    credentials.site === 'bigmodel'
      ? 'account:zai-individual-coding-plan'
      : 'account:bigmodel-individual-coding-plan'
  try {
    await connection.request(
      'provider/updateAccountConfig',
      {
        revision: `orca-${Date.now()}`,
        providers: {
          [credentials.providerId]: {
            access: {
              type: 'zhipu-account',
              accountType: credentials.site,
              mode: 'individual-coding-plan',
              entitled: true
            }
          },
          [otherProviderId]: {
            access: {
              type: 'zhipu-account',
              accountType: credentials.site === 'bigmodel' ? 'zai' : 'bigmodel',
              mode: 'individual-coding-plan',
              entitled: false
            }
          }
        }
      },
      { timeoutMs: 10_000, signal }
    )
    return 'pushed'
  } catch (error) {
    // Standalone CLI manages its own account runtime and returns -32018; let it run with its own auth.
    if (isZcodeAccountConfigUnavailable(error)) {
      return 'unsupported'
    }
    return 'skipped'
  }
}

export type ZcodeRuntimeHeadersResult = {
  response: Record<string, unknown>
  routedModel?: { providerId: string; modelId: string }
}

export function buildZcodeProviderRuntimeHeadersReply(
  params: unknown,
  credentials: ZcodePlanCredentials | null
): ZcodeRuntimeHeadersResult {
  const record = asRecord(params)
  const selection = asRecord(record?.modelSelection)
  const providerId = readString(selection?.providerId) ?? readString(record?.providerId)
  const modelId = readString(selection?.modelId)
  const routedModel = providerId && modelId ? { providerId, modelId } : undefined

  if (!credentials) {
    return {
      routedModel,
      response: {
        headersApplied: false,
        errorMessage: 'No ZCode Coding Plan credentials available in Orca'
      }
    }
  }

  const headers: Record<string, string> = {
    Authorization: `Bearer ${credentials.apiKey}`,
    'x-api-key': credentials.apiKey,
    ...(credentials.appVersion ? { 'User-Agent': `ZCode/${credentials.appVersion}` } : {})
  }

  return {
    routedModel,
    response: {
      headersApplied: true,
      headers,
      apiKey: credentials.apiKey
    }
  }
}
