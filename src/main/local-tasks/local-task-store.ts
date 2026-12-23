import { randomUUID } from 'node:crypto'
import { readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { parse, stringify } from 'yaml'
import { z } from 'zod'
import {
  LOCAL_TASK_ID_PATTERN,
  LOCAL_TASK_STATUSES,
  type LocalTask
} from '../../shared/local-tasks/local-task'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { withFileTransactionLock } from '../filesystem/file-transaction-lock'
import { renameWithWindowsRetry } from '../filesystem/windows-rename-retry'

// One Markdown file per task, YAML frontmatter + note body, the format proposed in #45936.
const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/
const TaskFields = lazyZodSchema(() =>
  z.object({
    title: z.string().min(1),
    status: z.enum(LOCAL_TASK_STATUSES),
    owner: z.string().min(1).optional(),
    project: z.string().min(1).optional(),
    created_by: z.string().min(1).optional(),
    created_at: z.string(),
    updated_at: z.string(),
    cancel_reason: z.string().min(1).optional()
  })
)

export function getLocalTasksFolder(): string {
  return process.env.ORCA_LOCAL_TASKS_DIR?.trim() || join(homedir(), '.orca', 'tasks')
}

const taskPath = (id: string): string => join(getLocalTasksFolder(), `${id}.md`)
// Holds the last number handed out, so a deleted task never gives its number back (R5).
const counterPath = (): string => join(getLocalTasksFolder(), '.last-id')

function parseTask(id: string, text: string): LocalTask | null {
  const match = FRONTMATTER.exec(text)
  if (!match) {
    return null
  }
  let fields: z.infer<typeof TaskFields>
  try {
    fields = TaskFields.parse(parse(match[1]))
  } catch {
    return null
  }
  const { created_by, created_at, updated_at, cancel_reason, ...rest } = fields
  const note = match[2].trim()
  return {
    id,
    ...rest,
    ...(note ? { note } : {}),
    createdBy: created_by,
    createdAt: created_at,
    updatedAt: updated_at,
    cancelReason: cancel_reason
  }
}

function formatTask(task: LocalTask): string {
  const yaml = stringify({
    title: task.title,
    status: task.status,
    owner: task.owner,
    project: task.project,
    created_by: task.createdBy,
    created_at: task.createdAt,
    updated_at: task.updatedAt,
    cancel_reason: task.cancelReason
  })
  return `---\n${yaml}---\n${task.note ? `${task.note}\n` : ''}`
}

async function readTask(id: string): Promise<LocalTask | null> {
  try {
    return parseTask(id, await readFile(taskPath(id), 'utf8'))
  } catch {
    return null
  }
}

async function taskIdsOnDisk(): Promise<string[]> {
  try {
    const names = await readdir(getLocalTasksFolder())
    return names
      .filter((name) => name.endsWith('.md'))
      .map((name) => name.slice(0, -3))
      .filter((id) => LOCAL_TASK_ID_PATTERN.test(id))
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return []
    }
    throw error
  }
}

const taskNumber = (id: string): number => Number(id.slice(2))

// Unreadable or malformed files are skipped so one bad edit never hides the rest.
export async function listLocalTasks(): Promise<LocalTask[]> {
  const ids = (await taskIdsOnDisk()).sort((a, b) => taskNumber(a) - taskNumber(b))
  const tasks = await Promise.all(ids.map(readTask))
  return tasks.filter((task): task is LocalTask => task !== null)
}

export async function getLocalTask(id: string): Promise<LocalTask> {
  const task = await readTask(id)
  if (!task) {
    throw new Error(`Task not found: ${id} (missing, or its file is malformed)`)
  }
  return task
}

// Readers see the old or the new file, never half of one; the rename retries past Windows AV locks.
async function writeAtomically(path: string, text: string): Promise<void> {
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`
  try {
    await writeFile(temporary, text, 'utf8')
    await renameWithWindowsRetry(temporary, path)
  } finally {
    await rm(temporary, { force: true })
  }
}

// Every write runs under one cross-process lock, so a claim's read-check-write is atomic.
function withTasksLock<T>(apply: () => Promise<T>): Promise<T> {
  return withFileTransactionLock(counterPath(), apply)
}

export function createLocalTask(
  input: Pick<LocalTask, 'title' | 'note' | 'project' | 'createdBy'>
): Promise<LocalTask> {
  return withTasksLock(async () => {
    const last = Number(await readFile(counterPath(), 'utf8').catch(() => '0')) || 0
    // Files count too: a lost counter must never let a new task overwrite an existing file.
    const next = Math.max(last, ...(await taskIdsOnDisk()).map(taskNumber)) + 1
    const at = new Date().toISOString()
    const task: LocalTask = {
      id: `T-${next}`,
      title: input.title,
      ...(input.note ? { note: input.note } : {}),
      status: 'todo',
      ...(input.project ? { project: input.project } : {}),
      ...(input.createdBy ? { createdBy: input.createdBy } : {}),
      createdAt: at,
      updatedAt: at
    }
    await writeAtomically(counterPath(), String(next))
    await writeAtomically(taskPath(task.id), formatTask(task))
    return task
  })
}

export function changeLocalTask(
  id: string,
  change: (task: LocalTask) => LocalTask
): Promise<LocalTask> {
  return withTasksLock(async () => {
    const next = change(await getLocalTask(id))
    await writeAtomically(taskPath(id), formatTask(next))
    return next
  })
}
