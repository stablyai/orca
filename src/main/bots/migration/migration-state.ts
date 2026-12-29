import { hasAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { mkdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { getCanonicalUserDataPath } from '../../persistence/loading-store/user-data-path'
import { durableWriteTempPath, writeFileDurable } from '../../filesystem/durable-file-write'

export type Receipt = { botId: string; name: string; chats: string[] }
export type Transfer = {
  id: string
  side: 'out' | 'in'
  subject: string
  peer: string
  botId: string
  chats: string[]
  whole: boolean
  paused: boolean
  automations?: string[]
  status: 'preparing' | 'sending' | 'complete' | 'aborted'
  digest?: string
  raw?: string
  receipt?: Receipt
  context?: Record<string, string>
}
type State = Record<string, Transfer>
let saved: Promise<State> | undefined
let tail = Promise.resolve()

function path() {
  return join(getCanonicalUserDataPath(), 'bot-migrations', 'v1.json')
}

function load() {
  return (saved ??= readFile(path(), 'utf8').then(
    (raw) => JSON.parse(raw) as State,
    (error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') {
        throw error
      }
      return {}
    }
  ))
}

export function serializedMigration<T>(work: (state: State) => Promise<T>): Promise<T> {
  const result = tail.then(async () => work(await load()))
  tail = result.then(
    () => {},
    () => {}
  )
  return result
}

export async function saveTransfer(transfer: Transfer) {
  const state = await load()
  const file = path()
  await mkdir(dirname(file), { recursive: true, mode: 0o700 })
  const next = { ...state, [transfer.id]: transfer }
  await writeFileDurable(durableWriteTempPath(file), file, JSON.stringify(next), 0o600)
  saved = Promise.resolve(next)
}

const live = new Set<string>()
export async function withChatWrite<T>(id: string, write: () => Promise<T>): Promise<T> {
  if (!hasAppEnvironment()) {
    return write()
  }
  const state = await load()
  for (const transfer of Object.values(state)) {
    if (
      transfer.status !== 'aborted' &&
      (transfer.side === 'out' || transfer.status !== 'complete') &&
      transfer.chats.includes(id)
    ) {
      throw new Error('This chat is read-only because it is moving or has moved.')
    }
  }
  const key = `${id}:${crypto.randomUUID()}`
  live.add(key)
  try {
    return await write()
  } finally {
    live.delete(key)
  }
}

export function writingChat(id: string) {
  return [...live].some((key) => key.startsWith(`${id}:`))
}

export async function importedContext(id: string) {
  if (!hasAppEnvironment()) {
    return undefined
  }
  for (const transfer of Object.values(await load())) {
    if (transfer.side === 'in' && transfer.status === 'complete' && transfer.chats.includes(id)) {
      return transfer.context?.[id]
    }
  }
  return undefined
}
