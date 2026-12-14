import { useEffect, useRef, useState } from 'react'
import { useAppStore } from '@/store/index'
import { joinGitFilePath, getRelativePathInsideRoot } from '@/lib/path'
import {
  resolveWorktreeGitCopy,
  resolveWorktreeGitCopyNow
} from '@/lib/workspace/ownership/worktree-git-copy'
import {
  getRuntimeGitStatus,
  getRuntimeGitIgnoredPaths
} from '@/runtime/source-control/git/runtime-git-status-client'
import { statRuntimePath } from '@/runtime/files/metadata/runtime-file-metadata-client'
import {
  artifactCandidate,
  changedArtifacts,
  type ArtifactSnapshot
} from '../../../../../../shared/native-chat/tools/native-chat-artifacts'
import type { NativeChatArtifact } from '../../../../../../shared/native-chat/tools/native-chat-turn-diffs'
import { useNativeChatFileOpen } from '../../links/actions/native-chat-link-click-context'

async function snapshot(
  worktreeId: string,
  worktreePath: string,
  hostId: string
): Promise<ArtifactSnapshot | null> {
  const copy = resolveWorktreeGitCopyNow(worktreeId)
  if (!copy || copy.hostId !== hostId) {
    return null
  }
  const context = {
    target: copy.transport,
    connectionId: copy.connectionId,
    worktreeId,
    worktreePath
  }
  const { entries } = await getRuntimeGitStatus(context, {
    includeLineStats: false,
    includeIgnored: false,
    admissionTier: 'background'
  })
  if (entries.length > 2000) {
    return null
  }
  const paths = new Set<string>()
  for (const entry of entries) {
    if (
      entry.status !== 'deleted' &&
      !entry.submoduleRoot &&
      !entry.submodule &&
      artifactCandidate(entry.path)
    ) {
      paths.add(entry.path)
    }
    if (paths.size > 64) {
      return null
    }
  }
  const ignored = new Set(await getRuntimeGitIgnoredPaths(context, [...paths]))
  const files = new Map<string, { size: number; mtime: number }>()
  const candidates = [...paths].filter((path) => !ignored.has(path))
  for (let i = 0; i < candidates.length; i += 4) {
    await Promise.all(
      candidates.slice(i, i + 4).map(async (path) => {
        const absolute = joinGitFilePath(worktreePath, path)
        if (!getRelativePathInsideRoot(absolute, worktreePath)) {
          return
        }
        const stat = await statRuntimePath(context, absolute)
        if (!stat.isDirectory) {
          files.set(absolute, stat)
        }
      })
    )
  }
  return files
}

type History = { scope: string; turns: Map<string, NativeChatArtifact[]> }

export function useNativeChatArtifacts(
  session: string,
  working: boolean,
  turn: string | undefined,
  enabled: boolean
): History['turns'] | undefined {
  const opener = useNativeChatFileOpen()
  const worktreeId = opener?.worktreeId
  const worktreePath = opener?.worktreePath
  const discover = useAppStore((state) => state.settings?.nativeChatDiscoverArtifacts === true)
  const hostId = useAppStore((state) =>
    enabled && discover && worktreeId ? resolveWorktreeGitCopy(state, worktreeId)?.hostId : null
  )
  const scope = JSON.stringify([session, worktreeId, worktreePath, hostId])
  const active = useRef<{ scope: string; before: Promise<ArtifactSnapshot | null> } | null>(null)
  const [history, setHistory] = useState<History>()
  const generation = useRef(0)
  useEffect(() => {
    generation.current++
  }, [scope])
  useEffect(() => {
    if (!hostId || !worktreeId || !worktreePath) {
      active.current = null
      return
    }
    const read = () => snapshot(worktreeId, worktreePath, hostId).catch(() => null)
    if (working) {
      if (active.current?.scope !== scope) {
        active.current = { scope, before: read() }
      }
      return
    }
    const prior = active.current
    active.current = null
    if (prior?.scope !== scope || !turn) {
      return
    }
    const current = generation.current
    void Promise.all([prior.before, read()]).then(([before, after]) => {
      if (current !== generation.current || !before || !after) {
        return
      }
      const files = changedArtifacts(before, after)
      if (!files.length) {
        return
      }
      setHistory((previous) => {
        const turns = new Map(previous?.scope === scope ? previous.turns : undefined)
        turns.set(turn, files)
        if (turns.size > 50) {
          turns.delete(turns.keys().next().value!)
        }
        return { scope, turns }
      })
    })
  }, [scope, working, turn, hostId, worktreeId, worktreePath])
  return history?.scope === scope ? history.turns : undefined
}
