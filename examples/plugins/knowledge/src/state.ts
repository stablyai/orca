import { atom, host, read, set } from 'orca'

export type KnowledgeContext = {
  bot: { id: string; name: string } | null
  binding: {
    botId: string
    vaultId: string
    folder: string
    state: string
    revision: number
    writesEnabled: boolean
  } | null
}
export type FileRow = {
  id: string
  revision: number
  hash: string
  title: string
  path: string
  kind: string
  type: string
}
export type RecordView = {
  offset: number
  id: string
  title: string
  path: string
  body: string
  revision: number
  hash: string
}

export const context = atom<KnowledgeContext | null>(null)
export const folder = atom('')
export const create = atom(false)
export const writes = atom(true)
export const query = atom('')
export const section = atom('section', 'browse', { persist: 'workspace' })
export const error = atom<string | null>(null)
export const busy = atom(false)
export const files = atom<FileRow[]>([])
export const record = atom<RecordView | null>(null)
export const nextOffset = atom<number | null>(null)
export const snapshot = atom<string | null>(null)
export const total = atom(0)
export const nextBodyOffset = atom<number | null>(null)
let sequence = 0
let requestSequence = 0
let pendingConfiguration: { key: string; requestId: string } | null = null

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function object(value: unknown): Record<string, unknown> {
  if (!isObject(value)) {
    throw new Error('Knowledge returned an invalid response')
  }
  return value
}

function text(value: unknown): string {
  if (typeof value !== 'string') {
    throw new Error('Knowledge returned an invalid text field')
  }
  return value
}

function number(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    throw new Error('Knowledge returned an invalid numeric field')
  }
  return value
}

function fail(reason: unknown): void {
  set(error, reason instanceof Error ? reason.message : String(reason))
}

export async function refresh(): Promise<void> {
  const current = ++sequence
  ++requestSequence
  set(context, null)
  set(files, [])
  set(record, null)
  set(error, null)
  set(busy, true)
  try {
    if (!host.has('knowledge.context')) {
      throw new Error(
        'This Orca build does not support Knowledge yet. Update Orca before connecting a folder.'
      )
    }
    const result = await host.call('knowledge.context')
    if (current !== sequence) {
      return
    }
    set(context, result)
    set(folder, result.binding?.folder ?? '')
    set(writes, result.binding?.writesEnabled ?? true)
    set(create, false)
    set(query, '')
    set(snapshot, null)
    set(nextOffset, null)
    set(total, 0)
    if (result.binding?.state === 'ready') {
      await browse(false, current)
    }
  } catch (reason) {
    if (current === sequence) {
      fail(reason)
    }
  } finally {
    if (current === sequence) {
      set(busy, false)
    }
  }
}

export async function connect(): Promise<void> {
  const current = read(context)
  if (!current?.bot || !read(folder).trim()) {
    return
  }
  const generation = sequence
  const input = {
    botId: current.bot.id,
    folder: read(folder).trim(),
    expectedRevision: current.binding?.revision ?? null,
    create: read(create),
    writesEnabled: read(writes)
  }
  const key = JSON.stringify(input)
  if (pendingConfiguration?.key !== key) {
    pendingConfiguration = { key, requestId: crypto.randomUUID() }
  }
  const pending = pendingConfiguration
  set(busy, true)
  set(error, null)
  try {
    await host.call('knowledge.configure', {
      ...input,
      requestId: pending.requestId
    })
    if (pendingConfiguration === pending) {
      pendingConfiguration = null
    }
    if (generation === sequence) {
      await refresh()
    }
  } catch (reason) {
    if (generation === sequence) {
      fail(reason)
    }
  } finally {
    if (generation === sequence) {
      set(busy, false)
    }
  }
}

export async function browse(append = false, current = sequence): Promise<void> {
  const selected = read(context)
  if (!selected?.bot || selected.binding?.state !== 'ready') {
    return
  }
  const request = ++requestSequence
  set(busy, true)
  set(error, null)
  try {
    const term = read(query).trim()
    const offset = append ? (read(nextOffset) ?? 0) : 0
    const result = object(
      await host.call('knowledge.query', {
        botId: selected.bot.id,
        query: {
          operation: term ? 'grep' : 'records',
          ...(term ? { query: term } : {}),
          limit: 20,
          offset,
          ...(append && read(snapshot) ? { snapshot: read(snapshot)! } : {})
        }
      })
    )
    if (current !== sequence || request !== requestSequence) {
      return
    }
    if (!Array.isArray(result.records)) {
      throw new Error('Knowledge returned an invalid file list')
    }
    const rows = result.records.map((value) => {
      const item = object(value)
      return {
        id: text(item.id),
        revision: number(item.revision),
        hash: text(item.hash),
        title: text(item.title),
        path: text(item.path),
        kind: text(item.kind),
        type: text(item.type)
      }
    })
    set(files, append ? [...read(files), ...rows] : rows)
    set(nextOffset, result.nextOffset === null ? null : number(result.nextOffset))
    set(snapshot, text(result.snapshot))
    set(total, number(result.total))
    if (!append) {
      set(record, null)
    }
    if (object(result.coverage).complete !== true) {
      set(
        error,
        'Some files are invalid or withheld. Review the folder’s validation issues before relying on a search miss.'
      )
    }
  } catch (reason) {
    if (current === sequence && request === requestSequence) {
      fail(reason)
    }
  } finally {
    if (current === sequence && request === requestSequence) {
      set(busy, false)
    }
  }
}

export async function openRecord(item: FileRow, offset = 0): Promise<void> {
  const selected = read(context)
  if (!selected?.bot) {
    return
  }
  const current = sequence
  const request = ++requestSequence
  set(busy, true)
  set(error, null)
  try {
    const result = object(
      await host.call('knowledge.query', {
        botId: selected.bot.id,
        query: {
          operation: 'record',
          id: item.id,
          expectedHash: item.hash,
          offset,
          maxChars: 4000
        }
      })
    )
    if (current !== sequence || request !== requestSequence) {
      return
    }
    const value = object(result.record)
    set(record, {
      offset: number(result.offset),
      id: text(value.id),
      title: text(value.title),
      path: text(value.path),
      revision: number(value.revision),
      hash: text(value.hash),
      body: text(value.body)
    })
    set(nextBodyOffset, result.nextOffset === null ? null : number(result.nextOffset))
  } catch (reason) {
    if (current === sequence && request === requestSequence) {
      fail(reason)
    }
  } finally {
    if (current === sequence && request === requestSequence) {
      set(busy, false)
    }
  }
}
