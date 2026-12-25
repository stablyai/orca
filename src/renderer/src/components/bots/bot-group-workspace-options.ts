export type Target = { id: string; hostId: string }
type Choice = Target & {
  name: string
  device: string
  path: string
  unavailable?: 'offline' | 'invalid'
}
export type Snapshot = {
  pendingStop?: boolean
  readOnlySeats?: string[]
  revision: number
  target: Target | null
  folders: readonly Choice[]
}

export function same(a: Target | null, b: Target | null) {
  return a?.id === b?.id && a?.hostId === b?.hostId
}

export function distinctLabel(
  row: { displayName: string; displayHint?: string } | undefined
): string | undefined {
  if (!row) {
    return undefined
  }
  return row.displayHint ? `${row.displayName} (${row.displayHint})` : row.displayName
}

export type PendingReadDelivery = {
  id: string
  file: string
  seat: string
  revision?: number
}

const PENDING_READ_PREFIX = 'orca:bot-group-workspace-read:'

export function pendingReadStorageKey(hostId: string, groupId: string): string {
  return `${PENDING_READ_PREFIX}${hostId}:${groupId}`
}

export function readPendingDelivery(key: string): PendingReadDelivery | undefined {
  try {
    const raw = globalThis.localStorage?.getItem(key)
    if (!raw) {
      return undefined
    }
    const p: unknown = JSON.parse(raw)
    if (
      typeof p === 'object' &&
      p !== null &&
      'id' in p &&
      'file' in p &&
      'seat' in p &&
      typeof p.id === 'string' &&
      typeof p.file === 'string' &&
      typeof p.seat === 'string'
    ) {
      return {
        id: p.id,
        file: p.file,
        seat: p.seat,
        ...('revision' in p && typeof p.revision === 'number' ? { revision: p.revision } : {})
      }
    }
    return undefined
  } catch {
    return undefined
  }
}

export function writePendingDelivery(key: string, value: PendingReadDelivery | undefined): void {
  try {
    if (!value) {
      globalThis.localStorage?.removeItem(key)
    } else {
      globalThis.localStorage?.setItem(key, JSON.stringify(value))
    }
  } catch {
    /* ignore storage errors */
  }
}

export async function reconcilePendingReadAcrossPages(
  readPage: (beforeSequence?: number) => Promise<{
    messages: { id: string; sequence?: number; workspaceRead?: { file: string; seat: string } }[]
    hasEarlier?: boolean
  }>,
  request: PendingReadDelivery
): Promise<boolean> {
  let beforeSequence: number | undefined
  while (true) {
    const page = await readPage(beforeSequence)
    if (
      page.messages.some(
        (m) =>
          m.id === request.id &&
          m.workspaceRead?.seat === request.seat &&
          m.workspaceRead.file === request.file
      )
    ) {
      return true
    }
    const earliest = page.messages[0]?.sequence
    if (
      !page.hasEarlier ||
      earliest === undefined ||
      (beforeSequence !== undefined && earliest >= beforeSequence)
    ) {
      return false
    }
    beforeSequence = earliest
  }
}

export function distinguish(folders: readonly Choice[]) {
  const rows = folders.map((folder) => {
    const parts = folder.path.split(/[\\/]/).filter(Boolean)
    const name = folder.name.includes(folder.path) ? (parts.at(-1) ?? '') : folder.name
    return { folder: { ...folder, name }, parents: parts.slice(0, -1) }
  })
  const key = (label: string) => label.trim().normalize().toLowerCase()
  const candidates = rows.map((row) => {
    const others = rows.filter(
      (r) =>
        r !== row &&
        key(r.folder.name) === key(row.folder.name) &&
        key(r.folder.device) === key(row.folder.device)
    )
    const suffix = (parts: string[], n: number) => parts.slice(-n).join('/')
    for (let n = 1; n <= row.parents.length + 1; n++) {
      const label = suffix(row.parents, n)
      if (!others.some((r) => key(suffix(r.parents, n)) === key(label))) {
        const namesakes = rows.filter(
          (r) => r !== row && key(r.folder.name) === key(row.folder.name)
        )
        const part = label.split('/')[0]
        const location = others.length
          ? others.every((r) => key(suffix(r.parents, n).split('/')[0]) !== key(part))
            ? part
            : label
          : ''
        const needsDevice = namesakes.some((r) => key(r.folder.device) !== key(row.folder.device))
        const hint = [needsDevice ? row.folder.device : '', location].filter(Boolean).join(' · ')
        return { folder: row.folder, label: label || '/', hint, ambiguous: false }
      }
    }
    return { folder: row.folder, label: row.parents.join('/') || '/', ambiguous: true }
  })
  const display = candidates.map(({ folder, hint }) =>
    hint === folder.device || hint?.startsWith(`${folder.device} · `)
      ? hint
      : [folder.device, hint].filter(Boolean).join(' · ')
  )
  const compact = candidates.map(({ folder }) => workspaceNameParts(folder.name).join(''))
  const displayNames = candidates.map(({ folder }, i) =>
    compact.some(
      (name, j) => i !== j && key(name) === key(compact[i]) && key(display[i]) === key(display[j])
    )
      ? folder.name
      : compact[i]
  )
  const rendered = displayNames.map((name, i) =>
    key([name, display[i]].filter(Boolean).join(' · '))
  )
  return candidates.map((row, i) => ({
    ...row,
    displayHint: display[i],
    displayName: displayNames[i],
    ambiguous:
      row.ambiguous ||
      !key(row.folder.name) ||
      !key(row.folder.device) ||
      candidates.some(
        (other, j) => i !== j && (same(row.folder, other.folder) || rendered[i] === rendered[j])
      )
  }))
}

export function confirmed(
  actual: Snapshot,
  target: Target | null,
  expected: number,
  saved: number
) {
  return actual.revision === saved && saved === expected + 1 && same(actual.target, target)
}

export function workspaceNameParts(label: string) {
  const letters = Array.from(label)
  return letters.length > 16
    ? [`${letters.slice(0, 8).join('')}…`, letters.slice(-6).join('')]
    : [label, '']
}

export function workspaceReadFailure(error: unknown) {
  const code = typeof error === 'object' && error && 'code' in error ? error.code : ''
  const message = error instanceof Error ? error.message : ''
  if (
    code === 'method_not_found' ||
    code === -32601 ||
    /unknown method|method not found/i.test(message)
  ) {
    return 'unsupported'
  }
  return code === 'remote_runtime_unavailable' || /offline|disconnected/i.test(message)
    ? 'offline'
    : 'read'
}

export { usePickerState } from './use-bot-group-workspace-picker'
