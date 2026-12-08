import type { AppState } from '@/store/types'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { getRelativePathInsideRoot } from '@/lib/path'
import { getRuntimeTargetForFileOwner } from '@/lib/files/access/file-owner-runtime-target'
import { editorTabFileAccess } from '@/lib/files/access/local-file-access'
import { getConnectionIdForFile } from '@/lib/workspace/ownership/connection-context'
import { runtimePathsExist } from '@/runtime/files/metadata/runtime-path-existence-batch'
import { readRuntimeFileContent } from '@/runtime/files/reads/runtime-file-read-client'
import type { ImportNavigationFileAccess } from './module-specifier-resolution'

export type ImportSourceFile = Pick<
  OpenFile,
  | 'filePath'
  | 'relativePath'
  | 'worktreeId'
  | 'runtimeEnvironmentId'
  | 'externalSshTargetId'
  | 'readOnly'
  | 'liveTail'
>

// Cmd/Ctrl-hover asks again on every pointer move; answer repeats from memory briefly.
const ANSWER_TTL_MS = 3_000

function createAnswerCache<Value>(): (key: string, load: () => Promise<Value>) => Promise<Value> {
  const answers = new Map<string, { expiresAt: number; value: Promise<Value> }>()
  return (key, load) => {
    const now = Date.now()
    const hit = answers.get(key)
    if (hit && hit.expiresAt > now) {
      return hit.value
    }
    for (const [entryKey, entry] of answers) {
      if (entry.expiresAt <= now) {
        answers.delete(entryKey)
      }
    }
    const value = load()
    answers.set(key, { expiresAt: now + ANSWER_TTL_MS, value })
    return value
  }
}

const rememberExistence = createAnswerCache<boolean[]>()
const rememberText = createAnswerCache<string | null>()

/** The workspace root the tab's relative path hangs from; null outside a workspace. */
export function importSourceRoot(file: ImportSourceFile): string | null {
  if (!file.relativePath || file.relativePath === file.filePath) {
    return null
  }
  const root = file.filePath.slice(0, file.filePath.length - file.relativePath.length - 1)
  return root && getRelativePathInsideRoot(file.filePath, root) !== null ? root : null
}

/** Reads through the tab's own host (local, SSH or paired runtime), never the focused one. */
export function createOpenFileImportAccess(
  state: AppState,
  file: ImportSourceFile
): ImportNavigationFileAccess | null {
  const target = getRuntimeTargetForFileOwner(state, file.worktreeId, file.runtimeEnvironmentId)
  const rootPath = importSourceRoot(file)
  if (!target || !rootPath) {
    return null
  }
  const connectionId = getConnectionIdForFile(file.worktreeId, file.filePath) ?? undefined
  const owner = JSON.stringify([target, file.worktreeId, file.externalSshTargetId ?? null])
  const context = { target, worktreeId: file.worktreeId, worktreePath: rootPath, connectionId }

  return {
    async pathsExist(paths) {
      const inside = paths.map((path) => getRelativePathInsideRoot(path, rootPath) !== null)
      const asked = paths.filter((_, index) => inside[index])
      const rows = await rememberExistence(`${owner}\0exists\0${asked.join('\0')}`, () =>
        runtimePathsExist(context, asked).then(
          (results) => results.map((row) => 'exists' in row && row.exists),
          () => asked.map(() => false)
        )
      )
      let next = 0
      return inside.map((isInside) => (isInside ? rows[next++] === true : false))
    },
    readText(path) {
      const relativePath = getRelativePathInsideRoot(path, rootPath)
      if (relativePath === null) {
        return Promise.resolve(null)
      }
      return rememberText(`${owner}\0text\0${path}`, async () => {
        try {
          const result = await readRuntimeFileContent({
            target,
            filePath: path,
            relativePath,
            worktreeId: file.worktreeId,
            connectionId,
            expectedExternalSshTargetId: file.externalSshTargetId,
            access: editorTabFileAccess(state, { ...file, filePath: path, relativePath })
          })
          return result.isBinary ? null : result.content
        } catch {
          return null
        }
      })
    }
  }
}
