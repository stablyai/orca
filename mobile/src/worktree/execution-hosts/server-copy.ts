// Copies of one server store (a cloned VM image, a migrated Mac, an exported WSL distro) share an installation
// id; only the running process tells them apart.

export type ServerCopy = { installationId?: string; runtimeId?: string }

/** One machine: the same installation, and not two different running processes. */
export function sameServerCopy(a: ServerCopy, b: ServerCopy): boolean {
  return (
    !!a.installationId &&
    a.installationId === b.installationId &&
    (!a.runtimeId || !b.runtimeId || a.runtimeId === b.runtimeId)
  )
}

/**
 * Each machine's best entry, in input order, whatever that order. An entry whose process is unknown competes
 * with its installation's one known copy, and is dropped beside two: it could be either, so it hides neither.
 */
export function bestServerCopies<T>(
  entries: readonly T[],
  copyOf: (entry: T) => ServerCopy,
  better: (a: T, b: T) => boolean
): T[] {
  const known = new Map<string, Map<string, number>>()
  const unknown = new Map<string, number>()
  const keep = (kept: number | undefined, at: number): number =>
    kept === undefined || better(entries[at]!, entries[kept]!) ? at : kept
  entries.forEach((entry, at) => {
    const { installationId, runtimeId } = copyOf(entry)
    if (!installationId) {
      return
    }
    if (!runtimeId) {
      unknown.set(installationId, keep(unknown.get(installationId), at))
      return
    }
    const copies = known.get(installationId) ?? new Map<string, number>()
    copies.set(runtimeId, keep(copies.get(runtimeId), at))
    known.set(installationId, copies)
  })
  const winners = new Set<number>()
  for (const copies of known.values()) {
    copies.forEach((at) => winners.add(at))
  }
  for (const [installationId, at] of unknown) {
    const copies = [...(known.get(installationId)?.values() ?? [])]
    if (copies.length === 0) {
      winners.add(at)
    } else if (copies.length === 1 && better(entries[at]!, entries[copies[0]!]!)) {
      winners.delete(copies[0]!)
      winners.add(at)
    }
  }
  return entries.filter((entry, at) => !copyOf(entry).installationId || winners.has(at))
}
