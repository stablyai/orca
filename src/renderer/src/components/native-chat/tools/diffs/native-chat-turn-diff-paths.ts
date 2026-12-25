import { useCallback, useContext, useMemo, useState, useSyncExternalStore } from 'react'
import { getRelativePathInsideRoot } from '@/lib/path'
import { NativeChatDisclosureContext } from '../../messages/disclosure/native-chat-disclosure-store'
import { nativeChatEditFileBaseName } from '../../../../../../shared/native-chat/tools/native-chat-edit-model'
import type { NativeChatTurnDiffFile } from '../../../../../../shared/native-chat/tools/native-chat-turn-diffs'

export type TurnDiffDisplayPath = {
  name: string
  compactDir: string
  fullRelative: string
  isDuplicate: boolean
}

const SCRATCH_RE = /(?:^|\/)(chat-scratch|agent-session-attachments)\/[^/]+(?:\/(.*))?$/
const HOME_RE = /^(?:\/(?:Users|home)\/|[A-Za-z]:\/Users\/)/
const noSub = () => () => {}
const rowKey = (f: NativeChatTurnDiffFile): string =>
  `turn-diff:${f.edits[0]?.target.messageId}:${f.path}`

/** O(F * depth) pass: strips worktree/scratch prefixes and disambiguates duplicate basenames. */
export function computeTurnDiffDisplayPaths(
  files: readonly Pick<NativeChatTurnDiffFile, 'path'>[],
  worktreePath: string | null
): TurnDiffDisplayPath[] {
  const byName = new Map<string, number[]>()
  const entries = files.map((file, i) => {
    const name = nativeChatEditFileBaseName(file.path)
    const group = byName.get(name) ?? []
    group.push(i)
    byName.set(name, group)
    const fullRelative = (getRelativePathInsideRoot(file.path, worktreePath) ?? file.path).replace(
      /\\/g,
      '/'
    )
    let dir = fullRelative
      .slice(0, Math.max(0, fullRelative.length - name.length))
      .replace(/\/+$/, '')
    const scratch = dir.match(SCRATCH_RE)
    if (scratch) {
      dir = scratch[2] ? `${scratch[1]}/${scratch[2]}` : scratch[1]
    } else if (HOME_RE.test(dir)) {
      const parts = dir.split('/').filter(Boolean)
      dir = parts.length > 3 ? `…/${parts.slice(-2).join('/')}` : dir
    }
    return { name, dir, segments: dir.split('/').filter(Boolean), fullRelative }
  })
  const compact = entries.map((e) =>
    e.segments.length <= 2
      ? e.dir
      : `${(byName.get(e.name)?.length ?? 0) > 1 ? '' : '…/'}${e.segments.slice(-2).join('/')}`
  )
  for (const indices of byName.values()) {
    let dup = indices.length > 1 ? indices.filter((i) => entries[i].segments.length > 2) : []
    for (let d = 2; dup.length > 1; d += 1) {
      const seen = new Map<string, number>()
      for (const i of dup) {
        compact[i] = entries[i].segments.slice(-d).join('/')
        seen.set(compact[i], (seen.get(compact[i]) ?? 0) + 1)
      }
      dup = dup.filter((i) => (seen.get(compact[i]) ?? 0) > 1 && entries[i].segments.length > d)
    }
  }
  return entries.map((e, i) => ({
    name: e.name,
    compactDir: compact[i],
    fullRelative: e.fullRelative,
    isDuplicate: (byName.get(e.name)?.length ?? 0) > 1
  }))
}

/** Single store subscription per rollup card, with local fallback outside a transcript. */
export function useTurnDiffExpandedSet(files: readonly NativeChatTurnDiffFile[]) {
  const store = useContext(NativeChatDisclosureContext)
  const [local, setLocal] = useState<ReadonlySet<string>>(() => new Set())
  const sig = useSyncExternalStore(
    store?.subscribe ?? noSub,
    () => (store ? files.map((f, i) => (store.read(rowKey(f)) ? String(i) : '')).join(',') : ''),
    () => ''
  )
  const expanded = useMemo(
    () =>
      store
        ? new Set(
            sig.split(',').flatMap((p) => (p && files[Number(p)] ? [files[Number(p)].path] : []))
          )
        : local,
    [files, local, sig, store]
  )
  const setManyOpen = useCallback(
    (targets: readonly NativeChatTurnDiffFile[], next: boolean) => {
      if (store) {
        targets.forEach((f) => store.write(rowKey(f), next))
        return
      }
      setLocal((prev) => {
        const updated = new Set(prev)
        targets.forEach((f) => (next ? updated.add(f.path) : updated.delete(f.path)))
        return updated
      })
    },
    [store]
  )
  return { expanded, setManyOpen }
}
