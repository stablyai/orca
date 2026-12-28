import type { Bot } from '#shared/bots/core/bot-record-schemas'
import type { TeammateWorkspaceFrames } from './teammate-workspace-frame'
import type {
  RuntimeMobileSessionTabsSnapshot,
  RuntimeMobileSessionTabsResult
} from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { TabPerson } from '../../../bots/team-share/teammate-rules'
import { personTabListOf, windowOwns } from './person-workspace-target'
import type { openEditorFileThroughLayoutOwner } from '../../files/editor-open-through-layout-owner'
import { isSafeMobileRelativePath } from '../../files/mobile-file-kind'
import { joinWorktreeRelativePath } from '../../../filesystem/runtime-relative-paths'

type OpenedFile = { relativePath: string; mode: 'edit' | 'diff'; oldPath?: string }

export type TabListFileOpenHost = {
  getBots(): readonly Bot[]
  resolveWorkspace(selector: string): Promise<{ id: string; path: string }>
  openInWindow(selector: string, file: OpenedFile): Promise<unknown>
  openInLayout(opening: Parameters<typeof openEditorFileThroughLayoutOwner>[1]): Promise<unknown>
  /** Rebuilds a list's rows from its saved layout, and publishes them. */
  republishFromSaved(list: string): void
  getRows(list: string): RuntimeMobileSessionTabsSnapshot | undefined
  listTabs(
    selector: string,
    clientNavigationId: string | undefined
  ): Promise<RuntimeMobileSessionTabsResult>
  /** Shows the opened row to its caller alone. */
  showToCaller(
    worktreeId: string,
    tabId: string,
    caller: { person: TabPerson; clientNavigationId: string }
  ): Promise<RuntimeMobileSessionTabsResult>
}

/** Opens a file as an editor tab in the tab list its caller writes to. */
export class TabListFileOpen {
  constructor(
    private readonly host: TabListFileOpenHost,
    private readonly teammateFrames: TeammateWorkspaceFrames
  ) {}

  /** A teammate opens a file in their agent's Home: an editor tab of their own workspace, opened the
   *  way a paired server opens one (main's layout), read from disk in the Home. A diff opens as on a
   *  windowless host: not at all. In a list the host's window holds, it opens there. */
  async open(
    worktreeSelector: string,
    file: OpenedFile,
    caller: { person: TabPerson; clientNavigationId?: string; activate?: boolean }
  ): Promise<RuntimeMobileSessionTabsResult> {
    const worktree = await this.host.resolveWorkspace(worktreeSelector)
    const list = personTabListOf(this.host.getBots(), worktree.id, caller.person)
    if (windowOwns(list)) {
      // A list the host's window holds (a worker workspace's, the owner's) opens it there, as
      // `files.open` does: beside its tabs, moving no screen but the caller's.
      await this.host.openInWindow(worktreeSelector, file)
      return this.host.listTabs(worktreeSelector, caller.clientNavigationId)
    }
    for (const path of [file.relativePath, file.oldPath]) {
      if (path !== undefined && !isSafeMobileRelativePath(path)) {
        throw new Error('invalid_relative_path')
      }
    }
    if (file.mode === 'diff') {
      // As `openDiff` answers on a host with no window (diff-open-through-layout-owner.ts).
      throw new Error('renderer_unavailable')
    }
    const filePath = joinWorktreeRelativePath(worktree.path, file.relativePath)
    await this.host.openInLayout({
      worktreeId: list,
      filePath,
      relativePath: file.relativePath,
      runtimeEnvironmentId: undefined,
      navigation: 'caller'
    })
    this.host.republishFromSaved(list)
    const row = this.host
      .getRows(list)
      ?.tabs.find(
        (tab) => (tab.type === 'file' || tab.type === 'markdown') && tab.filePath === filePath
      )
    if (row && caller.activate !== false && caller.clientNavigationId) {
      return this.host.showToCaller(worktree.id, row.id, {
        person: caller.person,
        clientNavigationId: caller.clientNavigationId
      })
    }
    return this.teammateFrames.frame(list, true, {
      clientNavigationId: caller.clientNavigationId
    })
  }
}
