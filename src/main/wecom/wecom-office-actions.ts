// WeCom office-business `tools` and `call` verbs over discovery-driven `/cli/*` open APIs.
import { errorMessage } from '#shared/errors/error-message'
import { isRecord } from '#shared/validation/record'
import { actsForOwner } from '#shared/bots/access/bot-acts-for'
import type { BotRequestAsker } from '#shared/bots/access/bot-acts-for'
import type { ConnectorActionResponse } from '#shared/connector-action-contract'
import {
  createWeComOpenApiClient,
  listServiceMethods,
  WeComOpenApiError,
  type WeComOpenApiClient,
  type WeComMethodInfo
} from './wecom-open-api-client'
import { listAllServiceMethods, methodDotName } from './wecom-open-api-schema'
import {
  resolveWeComOfficeLink,
  stripOfficeResult,
  type WeComOfficeLink
} from './wecom-office-resolve'

export { resolveWeComOfficeLink, stripOfficeResult, type WeComOfficeLink }

type Failure = Extract<ConnectorActionResponse, { ok: false }>

const OFFICE_TIMEOUT_MS = 60_000
const AUTH_FAILED_COOLDOWN_MS = 30_000
const OFFICE_CALL_MAX_PARAMS_BYTES = 200_000
const DEFAULT_SERVICE_CATALOG = [
  'calendar',
  'todo',
  'mail',
  'meeting',
  'doc',
  'sheet',
  'smartsheet',
  'disk',
  'contact'
] as const

let sharedClient: { key: string; client: WeComOpenApiClient } | null = null
const sharedFailureUntil = new Map<string, { untilMs: number; secret: string }>()

/** Test seam: reset in-memory client + auth cooldown caches. */
export function resetWeComOfficeClientForTests(): void {
  sharedClient = null
  sharedFailureUntil.clear()
}

const fail = (refusal: string, message: string): Failure => ({ ok: false, refusal, message })

const permissionHint =
  'Ask the owner to open WeCom Admin (企微管理后台) → 智能机器人 → 可使用权限 and enable the matching service scope.'

function isPermissionMessage(text: string): boolean {
  return /未授权|无权限|没有权限|权限不足|未开通|permission denied|not authorized|unauthorized|forbidden|no permission|no authorization|403\b|851008|893999|48002|60011|301002/i.test(
    text
  )
}

function mapOfficeError(error: unknown): Failure {
  if (error instanceof WeComOpenApiError) {
    if (error.errcode === 853000) {
      return fail(
        'auth_error',
        'WeCom 拒绝了机器人凭证（853000）：请检查企微连接中的 BotID 与 Secret 是否匹配并重新连接。'
      )
    }
    if (error.errcode === 853004 || error.errcode === 853005) {
      return fail(
        'auth_expired',
        '企业微信调用凭证已过期且自动刷新重试后仍失败（853004/853005），请稍后重试或重新连接企微机器人。'
      )
    }
    if (error.errcode === 45009) {
      return fail(
        'rate_limited',
        '企业微信接口触发频率限制（45009），请稍后再试，避免频繁重试鉴权接口。'
      )
    }
    if (isPermissionMessage(error.message)) {
      return fail(
        'no_permission',
        `WeCom 未授权该接口权限（${error.errcode}：${error.errmsg}）。${permissionHint}`
      )
    }
    if (error.errcode === 400) {
      return fail('invalid_args', error.message)
    }
    return fail('wecom_api_error', `WeCom 接口调用失败（${error.errcode}）：${error.errmsg}`)
  }
  const raw = errorMessage(error)
  if (isPermissionMessage(raw)) {
    return fail('no_permission', `WeCom 未授权该接口权限（${raw}）。${permissionHint}`)
  }
  // Never surface raw strings that might carry tokens or secrets beyond short safe text.
  return fail('wecom_api_error', `WeCom 调用失败：${raw.slice(0, 200)}`)
}

export function getWeComOpenApiClient(links: readonly WeComOfficeLink[]): WeComOpenApiClient {
  const cacheKey = links.map((l) => `${l.botWid}:${l.secret}`).join('|')
  if (sharedClient?.key !== cacheKey) {
    sharedClient = {
      key: cacheKey,
      client: createWeComOpenApiClient({
        getCredential: async (botWid) => {
          const local = links.find((l) => l.botWid === botWid)
          return local ? { botWid: local.botWid, secret: local.secret } : null
        }
      })
    }
  }
  return sharedClient.client
}

function methodSummary(spec: WeComMethodInfo) {
  return {
    path: spec.path,
    name: methodDotName(spec.path),
    httpMethod: spec.httpMethod,
    description: spec.description,
    inputSchema: spec.inputSchema
  }
}

function serviceNameFromDirectoryItem(item: unknown): string | undefined {
  if (typeof item === 'string') {
    return item
  }
  if (isRecord(item) && typeof item.name === 'string') {
    return item.name
  }
  return undefined
}

function directoryItemsFromDiscovery(discovery: unknown): string[] {
  if (!isRecord(discovery) || !Array.isArray(discovery.items)) {
    return []
  }
  return discovery.items
    .map(serviceNameFromDirectoryItem)
    .filter((name): name is string => Boolean(name))
}

function safeDisplayServiceName(service: string): string {
  return /^[a-z][a-z0-9_-]{0,31}$/.test(service) ? service : 'unknown'
}

export type WeComOfficeActInput = {
  verb: string
  ref?: string
  args: {
    workspace?: string
    text?: string
    service?: string
    method?: string
    path?: string
    params?: Record<string, unknown>
    refresh?: boolean
  }
}

export function isWeComOfficeVerb(verb: string): boolean {
  return verb === 'tools' || verb === 'call'
}

type OfficeContext = {
  links: readonly WeComOfficeLink[]
  signal?: AbortSignal
  /** Direct callers omit this (already owner-authorized); agent turns supply it and must be owner. */
  readIsFor?: () => Promise<BotRequestAsker>
}

const rememberAuthFailure = (link: WeComOfficeLink, error: unknown): void => {
  if (
    error instanceof WeComOpenApiError &&
    (error.errcode === 853000 || error.errcode === 853004 || error.errcode === 853005)
  ) {
    sharedFailureUntil.set(link.botWid, {
      untilMs: Date.now() + AUTH_FAILED_COOLDOWN_MS,
      secret: link.secret
    })
  }
}

const discoverOpts = (refresh: boolean | undefined, signal: AbortSignal | undefined) => ({
  ...(signal ? { signal } : {}),
  ...(refresh ? { refresh: true } : {})
})

async function handleWeComOfficeTools(
  input: WeComOfficeActInput,
  context: OfficeContext,
  client: WeComOpenApiClient,
  link: WeComOfficeLink
): Promise<ConnectorActionResponse> {
  const botWid = link.botWid
  try {
    const serviceArg = (input.args.service ?? input.args.method ?? input.ref)?.trim()
    if (serviceArg) {
      const schema = await client.discover(
        botWid,
        serviceArg,
        discoverOpts(input.args.refresh, context.signal)
      )
      const methods = listServiceMethods(schema)
      if (methods.length === 0) {
        return fail(
          'no_permission',
          `企业微信品类 \`${serviceArg}\` 未返回可调用的方法（当前机器人可能未开通该服务权限）。${permissionHint}`
        )
      }
      const allMethods = listAllServiceMethods(schema)
      return {
        ok: true,
        result: {
          service: serviceArg,
          description:
            isRecord(schema) && typeof schema.description === 'string' ? schema.description : '',
          methods: methods.map(methodSummary),
          methodCount: allMethods.length,
          ...(methods.length < allMethods.length
            ? {
                truncated: true,
                omittedMethodCount: allMethods.length - methods.length,
                truncationNote: `为控制返回体积，以上仅展示部分方法摘要；其余 ${allMethods.length - methods.length} 个已下发方法仍可直接通过 orca wecom call 调用。`
              }
            : {}),
          note: `调用方式：\`orca wecom call <path> --data '<JSON>'\`，例如 \`orca wecom call /calendar/schedules/list --data '{"begin_time":"2026-12-30 00:00:00"}'\`，也支持点分名称 \`${serviceArg}.<resource>.<method>\`（配合 --args/--params 或直接省略写 --data）。未授权的能力请到企微后台「智能机器人 → 可使用权限」开启。`
        }
      }
    }
    return {
      ok: true,
      result: await buildWeComServicesCatalog(client, botWid, input.args.refresh, context.signal)
    }
  } catch (error) {
    rememberAuthFailure(link, error)
    return mapOfficeError(error)
  }
}

async function buildWeComServicesCatalog(
  client: WeComOpenApiClient,
  botWid: string,
  refresh: boolean | undefined,
  signal: AbortSignal | undefined
): Promise<Record<string, unknown>> {
  let services: string[] = []
  let directoryNote: string | undefined
  try {
    const directory = await client.discover(botWid, undefined, discoverOpts(refresh, signal))
    services = directoryItemsFromDiscovery(directory)
  } catch (error) {
    directoryNote = errorMessage(error)
  }
  if (services.length === 0) {
    services = [...DEFAULT_SERVICE_CATALOG]
  }
  const entries = await Promise.all(
    services.map(async (name) => {
      const service = safeDisplayServiceName(name)
      try {
        const schema = await client.discover(botWid, service, discoverOpts(refresh, signal))
        const methods = listServiceMethods(schema)
        return {
          service,
          available: methods.length > 0,
          ...(isRecord(schema) && typeof schema.description === 'string'
            ? { description: schema.description }
            : {}),
          methodCount: listAllServiceMethods(schema).length,
          ...(methods.length < listAllServiceMethods(schema).length ? { truncated: true } : {}),
          methods: methods.map((m) => ({
            path: m.path,
            name: methodDotName(m.path),
            description: m.description
          })),
          ...(methods.length === 0
            ? { reason: `该品类暂未返回方法，可能未开通「可使用权限」。${permissionHint}` }
            : {})
        }
      } catch (error) {
        if (error instanceof WeComOpenApiError && error.errcode === 853000) {
          throw error
        }
        const msg = errorMessage(error)
        return {
          service,
          available: false,
          methodCount: 0,
          methods: [],
          reason: `${msg.includes('853004') || msg.includes('853005') ? '授权令牌过期' : '未开通该服务权限或暂时不可用'}。${permissionHint}`
        }
      }
    })
  )
  return {
    botWid,
    services: entries,
    ...(directoryNote ? { directoryNote } : {}),
    note: "上面对未授权的品类已标 available=false。选定品类后运行 `orca wecom tools --service <service>` 查看每个方法的 inputSchema，再用 `orca wecom call <path> --data '<JSON>'` 调用。写操作（create/update/cancel/delete/send）请核对参数后再执行。"
  }
}

type OfficeTarget =
  | { serviceName: string; resolvedPath: string; matchedMethod?: WeComMethodInfo }
  | { failure: Failure }

async function resolveOfficeTarget(
  target: string,
  botWid: string,
  client: WeComOpenApiClient,
  signal: AbortSignal
): Promise<OfficeTarget> {
  const normalizedPath = target.startsWith('/') ? target : `/${target}`
  if (target.includes('/')) {
    if (
      !/^\/[a-zA-Z0-9/_-]+$/.test(normalizedPath) ||
      normalizedPath.includes('//') ||
      normalizedPath.split('/').some((seg) => seg === '.' || seg === '..') ||
      normalizedPath.startsWith('/service/')
    ) {
      return { failure: fail('invalid_args', '不允许调用内部发现接口或包含非法字符的路径。') }
    }
    const serviceName = normalizedPath.split('/').find(Boolean) ?? ''
    if (!/^[a-z][a-z0-9_-]{0,31}$/.test(serviceName)) {
      return { failure: fail('invalid_args', '路径首段不是合法的企微服务品类名。') }
    }
    return { serviceName, resolvedPath: normalizedPath }
  }
  if (!/^[a-z][a-z0-9_-]{0,31}(\.[a-zA-Z0-9_-]+)+$/.test(target)) {
    return {
      failure: fail(
        'invalid_args',
        `无法识别的方法名 \`${target.slice(0, 80)}\`：支持以 \`/\` 开头的 path（如 \`/calendar/schedules/list\`）或点分名称（如 \`calendar.schedules.list\`）。`
      )
    }
  }
  const parts = target.split('.')
  const serviceName = parts[0]!
  let schema: unknown
  try {
    schema = await client.discover(botWid, serviceName, { signal })
  } catch (error) {
    return { failure: mapOfficeError(error) }
  }
  const matchedMethod = listAllServiceMethods(schema).find(
    (m) => methodDotName(m.path) === target || m.path.endsWith(`/${parts.join('/')}`)
  )
  if (!matchedMethod) {
    return {
      failure: fail(
        'unknown_method',
        `在企微 ${serviceName} 品类已下发的能力清单里找不到 \`${target}\`。请先运行 \`orca wecom tools --service ${serviceName}\` 查看该机器人实际可调用的方法（未开通权限的品类不会下发方法）。`
      )
    }
  }
  return { serviceName, resolvedPath: matchedMethod.path, matchedMethod }
}

async function confirmDiscoveredMethod(
  botWid: string,
  serviceName: string,
  resolvedPath: string,
  client: WeComOpenApiClient,
  signal: AbortSignal
): Promise<{ method: WeComMethodInfo } | { failure: Failure }> {
  try {
    const schema = await client.discover(botWid, serviceName, { signal })
    const found = listAllServiceMethods(schema).find((m) => m.path === resolvedPath)
    return found
      ? { method: found }
      : {
          failure: fail(
            'unknown_method',
            `企微 \`${serviceName}\` 服务发现未下发路径 \`${resolvedPath}\`（可能拼写有误或未开通该服务权限）。请用 \`orca wecom tools --service ${serviceName}\` 查看可用接口。`
          )
        }
  } catch (error) {
    return { failure: mapOfficeError(error) }
  }
}

async function handleWeComOfficeCall(
  input: WeComOfficeActInput,
  context: OfficeContext,
  client: WeComOpenApiClient,
  link: WeComOfficeLink
): Promise<ConnectorActionResponse> {
  const botWid = link.botWid
  const methodTarget = input.args.method ?? input.args.path ?? input.ref
  const serviceFilter = input.args.service?.trim()
  const params = input.args.params ?? {}
  if (Array.isArray(params)) {
    return fail('invalid_args', '调用参数必须是 JSON 对象（--data 或 --args 传 JSON 对象字符串）。')
  }
  if (Buffer.byteLength(JSON.stringify(params), 'utf8') > OFFICE_CALL_MAX_PARAMS_BYTES) {
    return fail('invalid_args', '调用参数过大（上限 200 KB）。')
  }
  if (!methodTarget || !methodTarget.trim()) {
    return fail(
      'invalid_args',
      "缺少要调用的方法：传斜杠 path（如 `orca wecom call /calendar/schedules/list --data '{}'`）或点分名称（如 `orca wecom call calendar.schedules.list --args '{}'`）。先运行 `orca wecom tools --service calendar` 查看可用方法。"
    )
  }
  const timeoutController = new AbortController()
  const timer = setTimeout(() => timeoutController.abort(), OFFICE_TIMEOUT_MS)
  const combinedSignal = context.signal
    ? AbortSignal.any([context.signal, timeoutController.signal])
    : timeoutController.signal

  try {
    const target = await resolveOfficeTarget(methodTarget.trim(), botWid, client, combinedSignal)
    if ('failure' in target) {
      return target.failure
    }
    const { serviceName, resolvedPath } = target
    if (serviceFilter && serviceFilter !== serviceName) {
      return fail(
        'invalid_args',
        `--service ${serviceFilter} 与目标路径所属品类 ${serviceName} 不一致。`
      )
    }
    let matchedMethod = target.matchedMethod
    if (!matchedMethod) {
      const checked = await confirmDiscoveredMethod(
        botWid,
        serviceName,
        resolvedPath,
        client,
        combinedSignal
      )
      if ('failure' in checked) {
        return checked.failure
      }
      matchedMethod = checked.method
    }
    if (context.signal?.aborted) {
      return fail('request_aborted', '请求已取消，未执行。')
    }
    const result = await client.call(botWid, resolvedPath, params, { signal: combinedSignal })
    return {
      ok: true,
      result: {
        path: resolvedPath,
        method: methodDotName(resolvedPath),
        ...(matchedMethod.description !== undefined
          ? { description: matchedMethod.description }
          : {}),
        data: stripOfficeResult(result)
      }
    }
  } catch (error) {
    if (timeoutController.signal.aborted && !context.signal?.aborted) {
      return fail('timeout', '企微接口请求超时（60s），请检查网络或缩小查询范围。')
    }
    rememberAuthFailure(link, error)
    return mapOfficeError(error)
  } finally {
    clearTimeout(timer)
  }
}

/** Routes `tools` and `call` from `wecomChatActions.act`; `host` is the resolved WeCom host. */
export async function handleWeComOfficeAct(
  input: WeComOfficeActInput,
  context: OfficeContext
): Promise<ConnectorActionResponse> {
  if (!isWeComOfficeVerb(input.verb)) {
    return fail('unsupported', `WeCom office actions do not support \`${input.verb}\`.`)
  }
  const resolved = resolveWeComOfficeLink({
    links: context.links,
    ...(input.args.workspace ? { workspace: input.args.workspace } : {})
  })
  if ('ok' in resolved) {
    return resolved
  }
  if (context.readIsFor) {
    const asker = await context
      .readIsFor()
      .catch((): { kind: 'unknown'; notOwner: true } => ({ kind: 'unknown', notOwner: true }))
    if (!actsForOwner([asker])) {
      return fail(
        'refused',
        'WeCom office tools are available only to the bot’s owner. Ask the owner to run this request.'
      )
    }
  }
  const { link } = resolved
  const cooldown = sharedFailureUntil.get(link.botWid)
  if (cooldown && cooldown.secret === link.secret && cooldown.untilMs > Date.now()) {
    return mapOfficeError(new WeComOpenApiError(853000, 'auth cooldown active'))
  }
  const client = getWeComOpenApiClient(context.links)
  return input.verb === 'tools'
    ? handleWeComOfficeTools(input, context, client, link)
    : handleWeComOfficeCall(input, context, client, link)
}
