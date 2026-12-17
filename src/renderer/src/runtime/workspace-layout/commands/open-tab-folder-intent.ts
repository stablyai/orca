// Store-free so the layout.apply call and the terminal create command can both take the intent.

/** A user's new-tab action in a strip that showed a folder's row. */
export type OpenTabFolderIntent = { worktreeId: string; groupId: string; folderId: string }

let pending: OpenTabFolderIntent | null = null

/**
 * Runs a user's new-tab action (＋ menu, new-tab shortcut). The first tab this window opens for it
 * in that workspace carries the folder to main, which puts it there as it opens it, and only when
 * the tab's group holds that folder. Tabs main opens itself (CLI, workers) never pass through here.
 * The intent lasts while the action runs: an action that settles later keeps it until it settles.
 */
export function openingInTabFolder<T>(intent: OpenTabFolderIntent | null, open: () => T): T {
  if (!intent) {
    return open()
  }
  pending = intent
  const done = (): void => {
    if (pending === intent) {
      pending = null
    }
  }
  let result: T
  try {
    result = open()
  } catch (error) {
    done()
    throw error
  }
  if (result instanceof Promise) {
    void result.then(done, done)
  } else {
    done()
  }
  return result
}

const OPENS_TAB: ReadonlySet<string> = new Set([
  'createTerminalTab',
  'openEditorTab',
  'openBrowserTab',
  'openAgentSessionTab',
  'openSimulatorTab',
  'openRoomTab'
])

/** An open command this window sends, with the folder of the action that opened it, taken once. */
export function withOpenTabFolder<C extends { type: string }>(worktreeId: string, command: C): C {
  const intent = pending
  const groupId = 'groupId' in command ? command.groupId : undefined
  if (
    !intent ||
    intent.worktreeId !== worktreeId ||
    !OPENS_TAB.has(command.type) ||
    ('tabFolder' in command && command.tabFolder !== undefined) ||
    (typeof groupId === 'string' && groupId !== intent.groupId)
  ) {
    return command
  }
  pending = null
  return { ...command, tabFolder: { id: intent.folderId } }
}
