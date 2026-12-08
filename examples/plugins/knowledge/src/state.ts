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
  hash: string
  path: string
  title: string
}
export const context = atom<KnowledgeContext | null>(null)
export const folder = atom('')
export const create = atom(false)
export const writes = atom(true)
export const query = atom('')
export const section = atom('section', 'browse', { persist: 'workspace' })
export const error = atom<string | null>(null)
export const notice = atom<string | null>(null)
export const incomplete = atom(false)
export const busy = atom(false)
export const files = atom<FileRow[]>([])
export const selectedFile = atom('')
export const expandedFolders = atom<string[]>([])
export const nextOffset = atom<number | null>(null)
export const snapshot = atom<string | null>(null)
export const total = atom(0)
let listedQuery = ''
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
  set(selectedFile, '')
  set(error, null)
  set(notice, null)
  set(incomplete, false)
  listedQuery = ''
  set(busy, true)
  try {
    if (!host.has('knowledge.context')) {
      throw new Error(
        'This Orca build lacks Knowledge host support. Loading this panel alone cannot add it.'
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
    set(expandedFolders, [])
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
  const botId = selected.bot.id
  const request = ++requestSequence
  set(busy, true)
  set(error, null)
  try {
    const term = read(query).trim()
    let replace = !append || term !== listedQuery
    let updated = false
    const load = (offset: number, observedSnapshot?: string) =>
      host.call('knowledge.query', {
        botId,
        query: {
          operation: term ? 'grep' : 'records',
          ...(term ? { query: term } : {}),
          limit: 50,
          offset,
          ...(observedSnapshot ? { snapshot: observedSnapshot } : {})
        }
      })
    let response: unknown
    try {
      response = await load(
        replace ? 0 : (read(nextOffset) ?? 0),
        replace ? undefined : (read(snapshot) ?? undefined)
      )
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : String(reason)
      if (replace || !message.includes('Knowledge catalog snapshot changed; restart paging')) {
        throw reason
      }
      if (current !== sequence || request !== requestSequence) {
        return
      }
      replace = true
      updated = true
      response = await load(0)
    }
    const result = object(response)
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
        hash: text(item.hash),
        path: text(item.path),
        title: text(item.title)
      }
    })
    const roots = (items: FileRow[]) =>
      items.flatMap((item) =>
        item.path.includes('/') ? [`folder:/${item.path.split('/')[0]}`] : []
      )
    const previousRoots = new Set(roots(read(files)))
    set(files, replace ? rows : [...read(files), ...rows])
    listedQuery = term
    set(notice, updated ? 'Knowledge changed. The file list has been refreshed.' : null)
    set(expandedFolders, [
      ...new Set([
        ...read(expandedFolders),
        ...roots(rows).filter((key) => !previousRoots.has(key))
      ])
    ])
    set(nextOffset, result.nextOffset === null ? null : number(result.nextOffset))
    set(snapshot, text(result.snapshot))
    set(total, number(result.total))
    if (replace && !rows.some((item) => item.id === read(selectedFile))) {
      set(selectedFile, '')
    }
    set(incomplete, object(result.coverage).complete !== true)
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

export async function openRecord(item: FileRow, preview = true): Promise<void> {
  const selected = read(context)
  if (!selected?.bot) {
    return
  }
  const current = sequence
  const request = ++requestSequence
  set(selectedFile, item.id)
  set(busy, true)
  set(error, null)
  try {
    if (!host.has('knowledge.openRecord')) {
      throw new Error('Restart Orca from this worktree to open Knowledge files in the main pane.')
    }
    await host.call('knowledge.openRecord', {
      botId: selected.bot.id,
      id: item.id,
      expectedHash: item.hash,
      preview
    })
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

export function selectFile(key: string, preview = true): void {
  const item = read(files).find((file) => file.id === key)
  if (item) {
    void openRecord(item, preview)
  }
}

export function toggleFolder(key: string, expanded: boolean): void {
  const next = new Set(read(expandedFolders))
  if (expanded) {
    next.add(key)
  } else {
    next.delete(key)
  }
  set(expandedFolders, [...next])
}
