// Which of the unsaved texts main stores for a paired server this window has had, so a clean file here says they ended.

import type { AppState } from '@/store/types'
import { currentWindowKey } from '@/lib/workspace/ownership/window-ownership-identity'
import { MAIN_WINDOW_KEY } from '../../../../../shared/window-ownership/window-claims'
import { pureClientDraftTabKey } from '../../../../../shared/workspace-session/pure-client-desktop-overlay'

/** Per server, from its last connection of this page: the files whose text this window had sent. */
const hadWhenConnectionEnded = new Map<string, ReadonlySet<string>>()

export function noteTextsHadAtDisconnect(environmentId: string, tabKeys: Iterable<string>): void {
  hadWhenConnectionEnded.set(environmentId, new Set(tabKeys))
}

/** Only the main window reads the stored texts, at start: after a reconnect main can hold one of a window closed since. */
export function knowsStoredText(environmentId: string, tabKey: string): boolean {
  return (
    currentWindowKey() === MAIN_WINDOW_KEY &&
    (hadWhenConnectionEnded.get(environmentId)?.has(tabKey) ?? true)
  )
}

/** The mirror draws such a file clean, so the first frame still has to bring its text. */
export function filesMirroredWithoutText({ openFiles }: Pick<AppState, 'openFiles'>): Set<string> {
  return new Set(
    openFiles.flatMap(({ id, mirroredFromRuntimeSession, runtimeEnvironmentId, ...file }) =>
      mirroredFromRuntimeSession &&
      !knowsStoredText(
        runtimeEnvironmentId ?? '',
        pureClientDraftTabKey(file.worktreeId, file.filePath)
      )
        ? [id]
        : []
    )
  )
}
