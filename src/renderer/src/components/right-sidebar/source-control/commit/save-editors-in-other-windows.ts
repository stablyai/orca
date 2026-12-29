// A window sees only its own editors, so Stage asks the other windows that show its files to save them.

import { EDITOR_NOT_SAVED_MESSAGE } from '@/components/editor/save/queue/editor-save-disk-precondition'
import { currentWindowKey } from '@/lib/workspace/ownership/window-ownership-client'
import { joinGitFilePath, joinPath } from '@/lib/path'
import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import { getLocalWindowsWslPathIdentity } from '#shared/file-access/wsl-path-aliases'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import { errorMessage } from '#shared/errors/error-message'
import type { StageEditorScope } from './git-path-mutation-editor-hold'

type SaveRequest = {
  kind: 'save'
  id: string
  windowKey: string
  scope: StageEditorScope
  paths: readonly string[]
}
type SaveAnswer = Pick<SaveRequest, 'id' | 'windowKey'> & {
  kind: 'answer'
  error?: string
  savedIgnore?: boolean
}

const CHANNEL_NAME = 'orca:save-editors-before-stage'
/** Long enough for a write over SSH; only a window that hangs or closes never answers. */
const ANSWER_TIMEOUT_MS = 30_000

/** The staged paths each open window shows in a tab, on the host they are staged on. */
async function pathsShownInOtherWindows(
  { worktreePath, runtimeEnvironmentId, hostId }: StageEditorScope,
  paths: readonly string[]
): Promise<Map<string, string[]>> {
  const environmentHostId = runtimeEnvironmentId && toRuntimeExecutionHostId(runtimeEnvironmentId)
  const windowsByPathKey = new Map<string, Set<string>>()
  // Not only tabs main calls dirty: it hears of the last keystrokes late.
  for (const tab of (await window.api.ownership?.listOtherWindowTabs?.()) ?? []) {
    const isOnAnotherHost =
      hostId && tab.fileHostId && ![hostId, environmentHostId].includes(tab.fileHostId)
    if (tab.isWindowOpen && tab.filePath && !isOnAnotherHost) {
      const pathKey = pathKeyOf(tab.filePath)
      const windowKeys = windowsByPathKey.get(pathKey) ?? new Set()
      windowsByPathKey.set(pathKey, windowKeys.add(tab.windowKey))
    }
  }
  const pathsByWindow = new Map<string, string[]>()
  if (windowsByPathKey.size === 0) {
    return pathsByWindow
  }
  for (const path of paths) {
    const windowKeys = new Set(
      [joinGitFilePath(worktreePath, path), joinPath(worktreePath, path)].flatMap((filePath) => [
        ...(windowsByPathKey.get(pathKeyOf(filePath)) ?? [])
      ])
    )
    for (const windowKey of windowKeys) {
      const shownPaths = pathsByWindow.get(windowKey) ?? []
      shownPaths.push(path)
      pathsByWindow.set(windowKey, shownPaths)
    }
  }
  return pathsByWindow
}

const pathKeyOf = (path: string): string => getLocalWindowsWslPathIdentity(path).aliasComparisonPath

/** Resolves once every other window that shows these files has saved; rejects if one could not. */
export async function saveEditorsInOtherWindows(
  scope: StageEditorScope,
  paths: readonly string[]
): Promise<boolean> {
  const pathsByWindow = await pathsShownInOtherWindows(scope, paths)
  if (pathsByWindow.size === 0) {
    return false
  }
  let savedIgnore = false
  const waitingFor = new Set(pathsByWindow.keys())
  const id = createNonSecureContextUuid()
  const channel = new BroadcastChannel(CHANNEL_NAME)
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await new Promise<void>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error(EDITOR_NOT_SAVED_MESSAGE)), ANSWER_TIMEOUT_MS)
      channel.onmessage = ({ data }: MessageEvent<SaveRequest | SaveAnswer>) => {
        if (data.kind !== 'answer' || data.id !== id || !waitingFor.delete(data.windowKey)) {
          return
        }
        if (data.error !== undefined) {
          reject(new Error(data.error))
          return
        }
        savedIgnore ||= data.savedIgnore === true
        if (waitingFor.size === 0) {
          resolve()
        }
      }
      for (const [windowKey, shownPaths] of pathsByWindow) {
        const request: SaveRequest = { kind: 'save', id, windowKey, scope, paths: shownPaths }
        channel.postMessage(request)
      }
    })
    return savedIgnore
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
    if (data.kind !== 'save' || data.windowKey !== windowKey) {
      return
    }
    const answer: SaveAnswer = { kind: 'answer', id: data.id, windowKey }
    try {
      const { saveOwnEditors } = await import('./git-path-mutation-editor-hold')
      answer.savedIgnore = await saveOwnEditors(data.scope, data.paths)
    } catch (error) {
      answer.error = errorMessage(error)
    }
    channel.postMessage(answer)
  }
  unsubs.push(() => channel.close())
}
