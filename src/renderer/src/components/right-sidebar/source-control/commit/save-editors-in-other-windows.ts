// A window sees only its own editors, so Stage asks the other windows that show its files to save them.

import { EDITOR_NOT_SAVED_MESSAGE } from '@/components/editor/save/queue/editor-save-disk-precondition'
import { currentWindowKey } from '@/lib/workspace/ownership/window-ownership-client'
import { joinGitFilePath, joinPath } from '@/lib/path'
import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import { getLocalWindowsWslPathIdentity } from '#shared/file-access/wsl-path-aliases'
import { errorMessage } from '#shared/errors/error-message'
import type { GitPathMutationEditorScope } from './git-path-mutation-editor-hold'

type SaveRequest = {
  kind: 'save'
  id: string
  windowKeys: readonly string[]
  scope: GitPathMutationEditorScope
  paths: readonly string[]
}
type SaveAnswer = { kind: 'answer'; id: string; windowKey: string; error?: string }

const CHANNEL_NAME = 'orca:save-editors-before-stage'
/** Long enough for a write over SSH; only a window that hangs or closes never answers. */
const ANSWER_TIMEOUT_MS = 30_000

/** Open windows with a tab at one of these paths; each compares the file's host itself. */
async function otherWindowsShowing(
  { worktreePath }: GitPathMutationEditorScope,
  paths: readonly string[]
): Promise<Set<string>> {
  // Not only tabs main calls dirty: it hears of the last keystrokes late.
  const tabs = ((await window.api.ownership?.listOtherWindowTabs?.()) ?? []).flatMap(
    ({ isWindowOpen, windowKey, filePath }) =>
      isWindowOpen && filePath ? [{ windowKey, pathKey: pathKeyOf(filePath) }] : []
  )
  if (tabs.length === 0) {
    return new Set()
  }
  const stagedKeys = new Set(
    paths.flatMap((path) => [
      pathKeyOf(joinGitFilePath(worktreePath, path)),
      pathKeyOf(joinPath(worktreePath, path))
    ])
  )
  return new Set(tabs.filter((tab) => stagedKeys.has(tab.pathKey)).map((tab) => tab.windowKey))
}

const pathKeyOf = (path: string): string => getLocalWindowsWslPathIdentity(path).aliasComparisonPath

/** Resolves once every other window that shows these files has saved; rejects if one could not. */
export async function saveEditorsInOtherWindows(
  scope: GitPathMutationEditorScope,
  paths: readonly string[]
): Promise<void> {
  const waitingFor = await otherWindowsShowing(scope, paths)
  if (waitingFor.size === 0) {
    return
  }
  const id = createNonSecureContextUuid()
  const channel = new BroadcastChannel(CHANNEL_NAME)
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await new Promise<void>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error(EDITOR_NOT_SAVED_MESSAGE)), ANSWER_TIMEOUT_MS)
      channel.onmessage = ({ data }: MessageEvent<SaveRequest | SaveAnswer>) => {
        if (data.kind !== 'answer' || data.id !== id) {
          return
        }
        if (data.error !== undefined) {
          reject(new Error(data.error))
        } else if (waitingFor.delete(data.windowKey) && waitingFor.size === 0) {
          resolve()
        }
      }
      const request: SaveRequest = { kind: 'save', id, windowKeys: [...waitingFor], scope, paths }
      channel.postMessage(request)
    })
  } finally {
    clearTimeout(timer)
    channel.close()
  }
}

/** Saves this window's editors when another window stages their files. */
export function installStageSavesForOtherWindows(unsubs: (() => void)[]): void {
  const channel = new BroadcastChannel(CHANNEL_NAME)
  channel.onmessage = async ({ data }: MessageEvent<SaveRequest | SaveAnswer>) => {
    const windowKey = currentWindowKey()
    if (data.kind !== 'save' || !data.windowKeys.includes(windowKey)) {
      return
    }
    const answer: SaveAnswer = { kind: 'answer', id: data.id, windowKey }
    try {
      const { saveOwnEditors } = await import('./git-path-mutation-editor-hold')
      await saveOwnEditors(data.scope, data.paths)
    } catch (error) {
      answer.error = errorMessage(error)
    }
    channel.postMessage(answer)
  }
  unsubs.push(() => channel.close())
}
