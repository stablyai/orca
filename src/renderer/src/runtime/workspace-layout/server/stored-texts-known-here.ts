// Which of the unsaved texts main stores for a paired server this window has had, so a clean file here says they ended.

import type { AppState } from '@/store/types'
import { currentWindowKey } from '@/lib/workspace/ownership/window-ownership-identity'
import { MAIN_WINDOW_KEY } from '../../../../../shared/window-ownership/window-claims'
import { pureClientDraftTabKey } from '../../../../../shared/workspace-session/pure-client-desktop-overlay'
import { unsavedDraftFiles } from '../../../../../shared/workspace-session/repeated-editor-files'
import type { TrackedDraft } from './pure-client-desktop-overlay-diff'

/** Per server, from its last connection of this page: the texts this window had sent, by file. */
const hadWhenConnectionEnded = new Map<string, ReadonlyMap<string, ReadonlySet<string>>>()
const closedConnections = new Set<string>()

export function noteTextsHadAtDisconnect(
  environmentId: string,
  sent: ReadonlyMap<string, TrackedDraft>
): void {
  hadWhenConnectionEnded.set(
    environmentId,
    new Map(
      [...sent].map(([tabKey, { entry }]) => [
        tabKey,
        new Set(unsavedDraftFiles([entry]).flatMap((file) => file.dirtyDraftContent ?? []))
      ])
    )
  )
}

/** After Disconnect or a new pairing, or while the server restarts: main can have set texts apart since. */
export function noteServerStreamClosed(environmentId: string): void {
  closedConnections.add(environmentId)
}

/** Only the main window reads the stored texts, at start: after a reconnect main can hold one of a window closed since. */
export function hadTextOf(environmentId: string, tabKey: string): boolean {
  return (
    currentWindowKey() === MAIN_WINDOW_KEY &&
    (hadWhenConnectionEnded.get(environmentId)?.has(tabKey) ?? true)
  )
}

const hadText = (environmentId: string, tabKey: string, text: string): boolean =>
  hadTextOf(environmentId, tabKey) &&
  (hadWhenConnectionEnded.get(environmentId)?.get(tabKey)?.has(text) ?? true)

/** Drawn by the mirror or before a Disconnect without the text a frame brings now, so the tab takes it. */
export function filesDrawnWithoutText(
  { openFiles }: Pick<AppState, 'openFiles'>,
  brought: AppState['editorDrafts']
): Set<string> {
  return new Set(
    openFiles.flatMap(({ id, mirroredFromRuntimeSession, runtimeEnvironmentId, ...file }) => {
      const text = brought[id]
      return text !== undefined &&
        (mirroredFromRuntimeSession || closedConnections.has(runtimeEnvironmentId ?? '')) &&
        !hadText(
          runtimeEnvironmentId ?? '',
          pureClientDraftTabKey(file.worktreeId, file.filePath),
          text
        )
        ? [id]
        : []
    })
  )
}
