import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { createHash } from 'node:crypto'
import { LARK_GUID, larkTaskLink } from '#shared/work-items/lark-links'
import * as z from 'zod'
import {
  LarkTaskRequestSchema,
  type LarkPage,
  type LarkResult,
  type LarkTask,
  type LarkTaskData,
  type LarkTaskRequest
} from '#shared/work-items/lark-tasks'
import { LarkCliError, runLarkCli } from './lark-task-cli'

const session = lazyZodSchema(() =>
  z.object({
    appId: z.string().min(1),
    identities: z.object({
      user: z.object({
        status: z.literal('ready'),
        openId: z.string().min(1),
        userName: z.string().optional()
      })
    })
  })
)
const envelope = lazyZodSchema(() =>
  z.object({ ok: z.literal(true), identity: z.literal('user'), data: z.unknown() })
)
const named = lazyZodSchema(() => z.object({ guid: z.string().regex(LARK_GUID), name: z.string() }))
const task = lazyZodSchema(() =>
  z.object({
    guid: z.string().regex(LARK_GUID),
    summary: z.string(),
    completed_at: z.string().regex(/^\d+$/),
    due: z
      .object({ timestamp: z.string().regex(/^\d{1,15}$/), is_all_day: z.boolean().optional() })
      .optional(),
    task_id: z.string().optional(),
    description: z.string().optional(),
    url: z.string().optional(),
    members: z.array(z.object({ role: z.string(), name: z.string().optional() })).optional()
  })
)

function readTask(row: z.infer<typeof task>): LarkTask {
  return {
    guid: row.guid,
    title: row.summary,
    completed: row.completed_at !== '0',
    due: row.due && { timestamp: Number(row.due.timestamp), allDay: row.due.is_all_day === true }
  }
}

function readPage<T>(data: unknown, item: z.ZodType<T>, cursor?: string): LarkPage<T> {
  const page = z
    .object({
      items: z.array(item),
      has_more: z.boolean(),
      page_token: z.string().optional()
    })
    .parse(data)
  if (page.has_more && (!page.page_token || cursor === page.page_token)) {
    throw new LarkCliError('failed')
  }
  return { items: page.items, cursor: page.has_more ? page.page_token : undefined }
}

type Reply = LarkTaskData[keyof LarkTaskData]

export async function requestLarkTasks(raw: unknown, run = runLarkCli): Promise<LarkResult<Reply>> {
  try {
    const request = LarkTaskRequestSchema.parse(raw)
    const profile = request.profile
    const invoke: typeof runLarkCli = (args, input) =>
      run(profile ? [...args, '--profile', profile] : args, input)
    return { ok: true, data: await execute(request, invoke) }
  } catch (error) {
    return { ok: false, errorCode: error instanceof LarkCliError ? error.reason : 'failed' }
  }
}

async function execute(request: LarkTaskRequest, run: typeof runLarkCli): Promise<Reply> {
  if (request.op === 'status' || request.op === 'create' || request.op === 'complete') {
    const status = session.safeParse(await run(['auth', 'status', '--json']))
    if (!status.success) {
      throw new LarkCliError('login')
    }
    const {
      appId,
      identities: { user }
    } = status.data
    const account = createHash('sha256').update(`${appId}/${user.openId}`).digest('hex')
    if (request.op === 'status') {
      return { account, userName: user.userName }
    }
    if (account !== request.account) {
      throw new LarkCliError('login')
    }
  }

  const call = async (args: string[], body?: unknown): Promise<unknown> => {
    const argv = ['task', ...args, '--as', 'user', '--format', 'json']
    if (body) {
      argv.push('--data', '-')
    }
    return envelope.parse(await run(argv, JSON.stringify(body))).data
  }
  const params = (value: object): string[] => ['--params', JSON.stringify(value)]
  const pagination = 'cursor' in request ? { page_token: request.cursor } : {}
  const page = { page_size: 50, ...pagination }
  switch (request.op) {
    case 'lists': {
      const data = request.query
        ? await call([
            '+tasklist-search',
            '--query',
            request.query,
            ...(request.cursor ? ['--page-token', request.cursor] : [])
          ])
        : await call(['tasklists', 'list', ...params(page)])
      return readPage(data, named, request.cursor)
    }
    case 'list': {
      const data = await call(['tasklists', 'get', ...params({ tasklist_guid: request.list })])
      const { tasklist } = z.object({ tasklist: named }).parse(data)
      if (tasklist.guid !== request.list) {
        throw new LarkCliError('failed')
      }
      return tasklist
    }
    case 'sections': {
      const data = await call([
        'sections',
        'list',
        ...params({ ...page, page_size: 10, resource_type: 'tasklist', resource_id: request.list })
      ])
      return readPage(data, named, request.cursor)
    }
    case 'tasks': {
      const scope = request.section
        ? { section_guid: request.section }
        : { tasklist_guid: request.list }
      const data = await call([
        request.section ? 'sections' : 'tasklists',
        'tasks',
        ...params({ ...page, ...scope, completed: request.completed })
      ])
      const rows = readPage(data, task, request.cursor)
      return { ...rows, items: rows.items.map(readTask) }
    }
    case 'detail': {
      const data = await call(['tasks', 'get', ...params({ task_guid: request.task })])
      const { task: row } = z.object({ task }).parse(data)
      if (row.guid !== request.task) {
        throw new LarkCliError('failed')
      }
      return {
        ...readTask(row),
        description: row.description ?? '',
        number: row.task_id,
        url: larkTaskLink(row.url, row.guid),
        assignees:
          row.members?.flatMap((m) => (m.role === 'assignee' && m.name ? [m.name] : [])) ?? []
      }
    }
    case 'create': {
      const data = await call(['tasks', 'create'], {
        summary: request.title,
        description: request.description || undefined,
        tasklists: [{ tasklist_guid: request.list }],
        client_token: request.clientToken,
        due: request.due
          ? { timestamp: String(Date.parse(request.due)), is_all_day: true }
          : undefined
      })
      return readTask(z.object({ task }).parse(data).task)
    }
    case 'complete': {
      const data = await call(['tasks', 'patch', ...params({ task_guid: request.task })], {
        task: { completed_at: request.completed ? String(Date.now()) : '0' },
        update_fields: ['completed_at']
      })
      const result = readTask(z.object({ task }).parse(data).task)
      if (result.guid !== request.task || result.completed !== request.completed) {
        throw new LarkCliError('failed')
      }
      return result
    }
  }
}
