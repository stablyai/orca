import { createHash, randomUUID } from 'node:crypto'
import { access, mkdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import type { BotGroup, BotGroupMessage } from '../../shared/bots/bot-group'
import type { BotGroupTranscript } from '../../shared/bots/bot-group-transcript'
import {
  TaskGroupApprovalFile,
  TaskGroupArchiveManifest,
  TaskGroupCreate,
  TaskGroupLaunchRequest,
  TaskGroupRead,
  TaskGroupSend,
  taskGroupCanonicalJson,
  type TaskGroupCreateResult,
  type TaskGroupDeleteResult,
  type TaskGroupExportPayload
} from '../../shared/bots/task-group-api'
import { rejectRemoteSelectionFlags } from '../dispatch/remote-selection-flag-rejection'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import {
  formatTaskGroupList,
  formatTaskGroupSend,
  formatTaskGroupTranscript
} from './task-group-format'

const MAX_REQUEST_BYTES = 64 * 1024
const MAX_APPROVAL_BYTES = 64 * 1024
const MAX_TASK_CARD_BYTES = 1024 * 1024
const MAX_TEXT_FILE_BYTES = 512 * 1024
const TASK_GROUP_SCOPE = 'task group commands; task groups are launched and archived on this computer.'

type Parser<T> = {
  safeParse(value: unknown):
    | { success: true; data: T }
    | { success: false; error: { issues: Array<{ message?: string; path?: PropertyKey[] }> } }
}

function stringFlag(ctx: HandlerContext, name: string): string | undefined {
  const value = ctx.flags.get(name)
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function requireStringFlag(ctx: HandlerContext, name: string): string {
  const value = stringFlag(ctx, name)
  if (!value) throw new RuntimeClientError('invalid_argument', `Missing required --${name}.`)
  return value
}

function positiveIntegerFlag(ctx: HandlerContext, name: string): number | undefined {
  const raw = stringFlag(ctx, name)
  if (raw === undefined) return undefined
  if (!/^[1-9]\d*$/.test(raw)) {
    throw new RuntimeClientError('invalid_argument', `--${name} must be a positive integer.`)
  }
  const value = Number(raw)
  if (!Number.isSafeInteger(value)) {
    throw new RuntimeClientError('invalid_argument', `--${name} is too large.`)
  }
  return value
}

function parseInput<T>(schema: Parser<T>, value: unknown, label: string): T {
  const parsed = schema.safeParse(value)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    const where = issue?.path?.length ? ` (${issue.path.map(String).join('.')})` : ''
    throw new RuntimeClientError(
      'invalid_argument',
      `${label} is invalid${where}: ${issue?.message ?? 'schema validation failed'}`
    )
  }
  return parsed.data
}

function parseJson<T>(bytes: Buffer, label: string, schema: Parser<T>): T {
  let value: unknown
  try {
    value = JSON.parse(bytes.toString('utf8'))
  } catch {
    throw new RuntimeClientError('invalid_argument', `${label} is not valid JSON.`)
  }
  const parsed = schema.safeParse(value)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    const where = issue?.path?.length ? ` (${issue.path.map(String).join('.')})` : ''
    throw new RuntimeClientError(
      'invalid_argument',
      `${label} is invalid${where}: ${issue?.message ?? 'schema validation failed'}`
    )
  }
  return parsed.data
}

async function readLocalFile(path: string, label: string, maxBytes: number): Promise<Buffer> {
  let bytes: Buffer
  try {
    bytes = await readFile(path)
  } catch (error) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Cannot read ${label} at ${path}: ${error instanceof Error ? error.message : String(error)}.`
    )
  }
  if (bytes.byteLength === 0) {
    throw new RuntimeClientError('invalid_argument', `${label} is empty: ${path}.`)
  }
  if (bytes.byteLength > maxBytes) {
    throw new RuntimeClientError('invalid_argument', `${label} is larger than ${maxBytes} bytes: ${path}.`)
  }
  return bytes
}

function relatedPath(baseDirectory: string, value: string): string {
  return isAbsolute(value) ? value : resolve(baseDirectory, value)
}

function sha256Hex(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex')
}

async function requireAbsent(path: string, label: string): Promise<void> {
  try {
    await access(path)
    throw new RuntimeClientError('invalid_argument', `${label} already exists: ${path}. Choose a fresh --out directory.`)
  } catch (error) {
    if (error instanceof RuntimeClientError) throw error
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

async function buildCreateParams(ctx: HandlerContext, requestPath: string): Promise<TaskGroupCreate> {
  const absoluteRequest = resolve(ctx.cwd, requestPath)
  const request = parseJson(
    await readLocalFile(absoluteRequest, 'launch request', MAX_REQUEST_BYTES),
    'launch request',
    TaskGroupLaunchRequest
  )
  const base = dirname(absoluteRequest)
  const cardBytes = await readLocalFile(
    relatedPath(base, request.taskCard),
    'task card',
    MAX_TASK_CARD_BYTES
  )
  const taskCardSha256 = sha256Hex(cardBytes)
  const approval = parseJson(
    await readLocalFile(relatedPath(base, request.approval), 'approval file', MAX_APPROVAL_BYTES),
    'approval file',
    TaskGroupApprovalFile
  )
  if (approval.taskId !== request.taskId) {
    throw new RuntimeClientError('invalid_argument', 'Approval file taskId does not match the launch request.')
  }
  if (approval.taskCardSha256 !== taskCardSha256) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Approval taskCardSha256 does not match the current task card bytes; the card changed after approval or was never approved.'
    )
  }

  const { result } = await ctx.client.call<{ bots: Array<{ id: string; name: string }> }>('bots.list')
  const bySelector = (selector: string): string => {
    const bot =
      result.bots.find((entry) => entry.id === selector) ??
      result.bots.find((entry) => entry.name.toLowerCase() === selector.toLowerCase())
    if (!bot) throw new RuntimeClientError('invalid_argument', `No bot named or identified by ${selector}.`)
    return bot.id
  }
  const defaultResponderBotId = bySelector(request.defaultResponder)
  const resolvedMembers = request.members.map(bySelector)
  if (new Set(resolvedMembers).size !== resolvedMembers.length) {
    throw new RuntimeClientError('invalid_argument', 'Member names resolve to the same bot more than once.')
  }
  // Create-time default responder is always the first member; the explicit parameter must match.
  const botIds = [defaultResponderBotId, ...resolvedMembers.filter((id) => id !== defaultResponderBotId)]
  const parsed = TaskGroupCreate.safeParse({
    schemaVersion: request.schemaVersion,
    taskId: request.taskId,
    template: request.template,
    groupName: request.groupName,
    botIds,
    defaultResponderBotId,
    taskCardSha256,
    approval: { approvedBy: approval.approvedBy, approvedAt: approval.approvedAt }
  })
  if (!parsed.success) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Resolved launch request is invalid: ${parsed.error.issues[0]?.message ?? 'schema validation failed'}`
    )
  }
  return parsed.data
}

function createResultText(result: TaskGroupCreateResult): string {
  const group = result.group
  const task = group.task
  const verb = result.created ? 'Created' : 'Already exists — returned existing'
  return `${verb} task group ${group.id} ${JSON.stringify(group.name)} for task ${task?.taskId ?? '(unknown)'} (revision ${group.revision}, default responder ${group.replyMode.kind === 'bot' ? group.replyMode.botId : group.replyMode.kind}).\nFirst post: orca group send --group ${group.id} --revision ${group.revision} --message-id <uuid> --text-file <task-card-message.md>`
}

export const TASK_GROUP_HANDLERS: Record<string, CommandHandler> = {
  'group create': async (ctx) => {
    rejectRemoteSelectionFlags(ctx.flags, TASK_GROUP_SCOPE)
    const params = await buildCreateParams(ctx, requireStringFlag(ctx, 'request'))
    const response = await ctx.client.call<TaskGroupCreateResult>('bots.taskGroups.create', params)
    printResult(response, ctx.json, createResultText)
  },

  'group list': async (ctx) => {
    rejectRemoteSelectionFlags(ctx.flags, TASK_GROUP_SCOPE)
    const response = await ctx.client.call<{ groups: BotGroup[] }>('bots.taskGroups.list')
    printResult(response, ctx.json, (value) => formatTaskGroupList(value.groups))
  },

  'group show': async (ctx) => {
    rejectRemoteSelectionFlags(ctx.flags, TASK_GROUP_SCOPE)
    const beforeSequence = positiveIntegerFlag(ctx, 'before')
    const params = parseInput(
      TaskGroupRead,
      {
        groupId: requireStringFlag(ctx, 'group'),
        ...(stringFlag(ctx, 'thread') ? { threadId: stringFlag(ctx, 'thread') } : {}),
        ...(beforeSequence !== undefined ? { beforeSequence } : {}),
        ...(ctx.flags.has('include-replies') ? { includeReplies: true } : {})
      },
      'group show'
    )
    const response = await ctx.client.call<BotGroupTranscript>('bots.taskGroups.read', params)
    printResult(response, ctx.json, formatTaskGroupTranscript)
  },

  'group send': async (ctx) => {
    rejectRemoteSelectionFlags(ctx.flags, TASK_GROUP_SCOPE)
    const inlineText = stringFlag(ctx, 'text')
    const textFile = stringFlag(ctx, 'text-file')
    if (inlineText && textFile) {
      throw new RuntimeClientError('invalid_argument', 'Use either --text or --text-file, not both.')
    }
    let text = inlineText
    if (!text && textFile) {
      const path = resolve(ctx.cwd, textFile)
      text = (await readLocalFile(path, 'message text file', MAX_TEXT_FILE_BYTES)).toString('utf8')
    }
    if (!text?.trim()) throw new RuntimeClientError('invalid_argument', 'Message text is required (--text or --text-file).')
    const followUps = stringFlag(ctx, 'follow-ups')
    if (followUps && followUps !== 'steer' && followUps !== 'queue') {
      throw new RuntimeClientError('invalid_argument', '--follow-ups takes steer or queue.')
    }
    const revision = positiveIntegerFlag(ctx, 'revision')
    if (revision === undefined) {
      throw new RuntimeClientError('invalid_argument', 'Missing required --revision.')
    }
    const params = parseInput(
      TaskGroupSend,
      {
        groupId: requireStringFlag(ctx, 'group'),
        revision,
        messageId: stringFlag(ctx, 'message-id') ?? randomUUID(),
        text,
        ...(followUps ? { followUps } : {})
      },
      'group send'
    )
    const response = await ctx.client.call<{ message: BotGroupMessage }>('bots.taskGroups.send', params)
    printResult(response, ctx.json, (value) => formatTaskGroupSend(value.message))
  },

  'group archive': async (ctx) => {
    rejectRemoteSelectionFlags(ctx.flags, TASK_GROUP_SCOPE)
    const groupId = requireStringFlag(ctx, 'group')
    const response = await ctx.client.call<TaskGroupExportPayload>('bots.taskGroups.export', { groupId })
    const payload = response.result
    const canonicalSnapshot = taskGroupCanonicalJson(payload.snapshot)
    const snapshotSha256 = sha256Hex(canonicalSnapshot)
    if (snapshotSha256 !== payload.snapshotSha256) {
      throw new RuntimeClientError(
        'invalid_runtime_response',
        'The host returned a snapshot whose canonical hash does not match snapshotSha256.'
      )
    }
    const outDir = resolve(ctx.cwd, requireStringFlag(ctx, 'out'))
    await mkdir(outDir, { recursive: true })
    const snapshotPath = join(outDir, 'snapshot.json')
    const manifestPath = join(outDir, 'manifest.json')
    await requireAbsent(snapshotPath, 'Archive snapshot')
    await requireAbsent(manifestPath, 'Archive manifest')
    const manifest = TaskGroupArchiveManifest.parse({
      schemaVersion: 1,
      kind: 'orca-task-group-archive',
      groupId: payload.groupId,
      taskId: payload.taskId,
      exportedAt: payload.exportedAt,
      snapshot: {
        file: 'snapshot.json',
        bytes: Buffer.byteLength(canonicalSnapshot, 'utf8'),
        sha256: snapshotSha256
      }
    })
    await writeFile(snapshotPath, canonicalSnapshot, { encoding: 'utf8', flag: 'wx', mode: 0o600 })
    try {
      await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n', {
        encoding: 'utf8',
        flag: 'wx',
        mode: 0o600
      })
    } catch (error) {
      await unlink(snapshotPath).catch(() => undefined)
      throw error
    }
    const view = {
      groupId: payload.groupId,
      taskId: payload.taskId,
      groupRevision: payload.groupRevision,
      exportedAt: payload.exportedAt,
      snapshotSha256,
      snapshotPath,
      manifestPath
    }
    printResult(
      { ...response, result: view },
      ctx.json,
      (value) =>
        `Archived task ${value.taskId} group ${value.groupId} at revision ${value.groupRevision}.\nSnapshot: ${value.snapshotPath}\nManifest: ${value.manifestPath}\nAfter the Owner confirms closure, delete with: orca group delete --group ${value.groupId} --archive-manifest ${JSON.stringify(value.manifestPath)}`
    )
  },

  'group delete': async (ctx) => {
    rejectRemoteSelectionFlags(ctx.flags, TASK_GROUP_SCOPE)
    const groupId = requireStringFlag(ctx, 'group')
    const archiveManifestPath = resolve(ctx.cwd, requireStringFlag(ctx, 'archive-manifest'))
    const response = await ctx.client.call<TaskGroupDeleteResult>('bots.taskGroups.delete', {
      groupId,
      archiveManifestPath
    })
    printResult(response, ctx.json, (value) =>
      value.alreadyDeleted
        ? `Task group ${value.groupId} was already deleted; archive record is intact (task ${value.taskId}).`
        : `Deleted task group ${value.groupId} after verifying archive ${value.snapshotSha256} (task ${value.taskId}).`
    )
  }
}
