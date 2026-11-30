import { access, constants, readdir } from 'node:fs/promises'
import { delimiter, isAbsolute, join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { z } from 'zod'
import {
  FEISHU_CHAT_ID,
  FEISHU_MESSAGE_ID,
  FEISHU_THREAD_ID,
  FEISHU_USER_ID
} from '../../shared/automation-feishu-triggers'
import { compareNumericLocaleText } from '../../shared/i18n/locale-text-collators'

const MESSAGES = '/open-apis/im/v1/messages'
const id = z.string().regex(FEISHU_MESSAGE_ID)
const Message = z.object({
  message_id: id,
  chat_id: z.string().regex(FEISHU_CHAT_ID),
  create_time: z
    .string()
    .regex(/^\d{1,15}$/)
    .transform(Number),
  deleted: z.boolean().optional(),
  root_id: z.string().optional(),
  parent_id: z.string().optional(),
  thread_id: z.string().optional(),
  message_position: z.coerce.string().optional(),
  thread_message_position: z.coerce.string().optional(),
  sender: z
    .object({
      id: z.string(),
      sender_type: z.string(),
      sender_name: z.string().optional()
    })
    .nullish(),
  mentions: z.array(z.object({ id: z.string() })).nullish(),
  body: z.object({ content: z.string() }).nullish()
})

export type FeishuMessage = z.infer<typeof Message>
export type FeishuAccount = {
  appId: string
  ownerId: string
  brand: 'feishu' | 'lark'
}
export type FeishuFeed =
  | { kind: 'mentioned' }
  | { kind: 'direct_message' }
  | { kind: 'chat'; id: string }
  | { kind: 'thread'; id: string; chatId: string }
export type FeishuWindow = { from: number; until: number; pageToken?: string }
export type FeishuPage = { messages: FeishuMessage[]; next?: string }
export type FeishuApi = {
  account(): Promise<FeishuAccount>
  page(feed: FeishuFeed, window: FeishuWindow): Promise<FeishuPage>
}

export class FeishuReadError extends Error {
  constructor(
    message: string,
    readonly rateLimited = false
  ) {
    super(message)
  }
}

async function executable(): Promise<string> {
  const windows = process.platform === 'win32'
  const name = windows ? 'lark-cli.exe' : 'lark-cli'
  const entries = (process.env.PATH ?? '').split(delimiter).filter((path) => isAbsolute(path))
  const nvm = process.env.NVM_HOME
  if (windows && nvm && isAbsolute(nvm)) {
    const versions = await readdir(nvm, { withFileTypes: true }).catch(() => [])
    entries.push(
      ...versions
        .filter((version) => version.isDirectory() && /^v\d+\.\d+\.\d+$/.test(version.name))
        .map((version) => version.name)
        .sort((left, right) => compareNumericLocaleText(right, left))
        .map((version) => join(nvm, version))
    )
  }
  for (const entry of entries) {
    // The npm package ships the native executable alongside its Windows shim.
    const candidates = windows
      ? [join(entry, name), join(entry, 'node_modules', '@larksuite', 'cli', 'bin', name)]
      : [join(entry, name)]
    for (const candidate of candidates) {
      if (
        await access(candidate, constants.X_OK).then(
          () => true,
          () => false
        )
      ) {
        return candidate
      }
    }
  }
  throw new FeishuReadError('Install lark-cli on the Orca host and add it to PATH.')
}

const Auth = z.object({
  appId: z.string().regex(/^cli_[a-zA-Z0-9]+$/),
  brand: z.enum(['feishu', 'lark']),
  identities: z.object({
    user: z.object({
      status: z.literal('ready'),
      available: z.literal(true),
      openId: z.string().regex(FEISHU_USER_ID),
      tokenStatus: z.enum(['valid', 'needs_refresh'])
    })
  })
})

const ApiReply = z.object({ ok: z.literal(true), identity: z.literal('user'), data: z.unknown() })
const Problem = z.object({
  error: z.object({
    code: z.union([z.string(), z.number()]).optional(),
    status: z.number().optional(),
    type: z.string().optional(),
    subtype: z.string().optional()
  })
})
const SearchItem = z.object({ meta_data: z.object({ message_id: id }) })

function json(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

function readPage<T>(data: unknown, shape: z.ZodType<T>, previous?: string) {
  const result = z
    .object({
      items: z.array(shape),
      has_more: z.boolean(),
      page_token: z.string().optional()
    })
    .safeParse(data)
  if (!result.success) {
    throw new FeishuReadError('lark-cli returned an incomplete message page.')
  }
  const { items, has_more: more, page_token: next } = result.data
  if (more && (!next || next === previous)) {
    throw new FeishuReadError('lark-cli returned an invalid page cursor.')
  }
  return { items, next: more ? next : undefined }
}

const isoSeconds = (time: number) => new Date(time).toISOString().replace(/\.\d{3}Z$/, '+00:00')

export function createFeishuApi(profile: string | undefined, signal: AbortSignal): FeishuApi {
  let program: Promise<string> | undefined

  async function command(args: string[]): Promise<unknown> {
    signal.throwIfAborted()
    const result = await runProcess({
      program: await (program ??= executable()),
      args: [...(profile ? ['--profile', profile] : []), ...args],
      signal,
      timeoutMs: 20_000,
      maxOutputBytes: 16 * 1024 * 1024,
      killOnOutputLimit: true,
      env: {
        ...process.env,
        LARKSUITE_CLI_NO_UPDATE_NOTIFIER: '1',
        LARKSUITE_CLI_NO_SKILLS_NOTIFIER: '1'
      }
    }).catch(() => {
      throw new FeishuReadError('Could not start lark-cli.')
    })
    signal.throwIfAborted()
    const reply = json(result.stdout)
    const outputError = Problem.safeParse(reply)
    const stderrError = Problem.safeParse(json(result.stderr))
    const problem = outputError.success ? outputError.data.error : stderrError.data?.error
    if (result.code !== 0 || result.timedOut || result.outputTruncated || problem) {
      // Replies and stderr can contain private account and message data.
      const limited =
        problem?.status === 429 ||
        Number(problem?.code) === 99991400 ||
        problem?.type === 'rate_limit' ||
        problem?.subtype === 'rate_limit'
      throw new FeishuReadError('lark-cli could not read Feishu as the signed-in user.', limited)
    }
    return reply
  }

  async function api(
    method: 'GET' | 'POST',
    path: string,
    params: Record<string, string | string[]>,
    data?: unknown
  ): Promise<unknown> {
    const reply = ApiReply.safeParse(
      await command([
        'api',
        method,
        path,
        '--as',
        'user',
        '--params',
        JSON.stringify(params),
        ...(data ? ['--data', JSON.stringify(data)] : [])
      ])
    )
    if (!reply.success) {
      throw new FeishuReadError('lark-cli did not return a successful user response.')
    }
    return reply.data.data
  }

  async function getMessages(ids: string[]): Promise<FeishuMessage[]> {
    const result = z
      .object({ items: z.array(Message) })
      .safeParse(
        await api('GET', `${MESSAGES}/mget`, { message_ids: ids, with_sender_name: 'true' })
      )
    if (!result.success) {
      throw new FeishuReadError('lark-cli returned invalid message details.')
    }
    return result.data.items
  }

  return {
    async account() {
      const auth = Auth.safeParse(await command(['auth', 'status', '--json']))
      if (!auth.success) {
        throw new FeishuReadError('Sign in to lark-cli with a user profile on the Orca host.')
      }
      const { appId, brand, identities } = auth.data
      return { appId, brand, ownerId: identities.user.openId }
    },
    async page(feed, { from, until, pageToken }) {
      const token = pageToken ? { page_token: pageToken } : undefined
      if (feed.kind === 'mentioned' || feed.kind === 'direct_message') {
        const mention = feed.kind === 'mentioned'
        const page = readPage(
          await api(
            'POST',
            `${MESSAGES}/search`,
            { ...token, page_size: '30' },
            {
              query: '',
              filter: {
                chat_type: mention ? 'group' : 'p2p',
                exclude_from_types: ['bot'],
                ...(mention ? { is_at_me: true } : {}),
                time_range: { start_time: isoSeconds(from), end_time: isoSeconds(until + 999) }
              }
            }
          ),
          SearchItem,
          pageToken
        )
        const ids = page.items.map(({ meta_data }) => meta_data.message_id)
        return { messages: ids.length ? await getMessages(ids) : [], next: page.next }
      }
      let thread = feed.kind === 'thread' ? feed.id : undefined
      if (thread && !FEISHU_THREAD_ID.test(thread)) {
        const [root] = await getMessages([thread])
        if (root && feed.kind === 'thread' && root.chat_id !== feed.chatId) {
          return { messages: [] }
        }
        thread =
          root?.thread_id && FEISHU_THREAD_ID.test(root.thread_id) ? root.thread_id : undefined
      }
      const page = readPage(
        await api('GET', MESSAGES, {
          ...token,
          container_id_type: thread ? 'thread' : 'chat',
          container_id: thread ?? (feed.kind === 'thread' ? feed.chatId : feed.id),
          page_size: '50',
          with_sender_name: 'true',
          sort_type: thread ? 'ByCreateTimeDesc' : 'ByCreateTimeAsc',
          ...(thread
            ? {}
            : {
                start_time: String(Math.floor(from / 1000)),
                end_time: String(Math.ceil(until / 1000)),
                only_thread_root_messages: feed.kind === 'chat' ? 'true' : 'false'
              })
        }),
        Message,
        pageToken
      )
      const outsideThreadWindow = thread && page.items.some((item) => item.create_time < from)
      const messages =
        thread && feed.kind === 'thread'
          ? page.items.map((message) => ({
              ...message,
              thread_id: thread,
              ...(FEISHU_MESSAGE_ID.test(feed.id) && message.message_id !== feed.id
                ? { root_id: feed.id }
                : {})
            }))
          : page.items
      return { messages, next: outsideThreadWindow ? undefined : page.next }
    }
  }
}
