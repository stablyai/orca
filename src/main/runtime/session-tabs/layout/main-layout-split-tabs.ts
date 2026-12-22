// Main writes a `--split` tab and its pane in one step, for a terminal, a file or a chat.

import { randomUUID } from 'node:crypto'
import { runKeyedSerializedOperation } from '../../../../shared/concurrency/keyed-serialized-operations'
import {
  tabSplitPlacement,
  type TabSplit
} from '../../../../shared/workspace-layout/tab-groups/tab-split-placement'
import type { LayoutApplyReply } from '../../../../shared/workspace-layout/workspace-layout-command-types'
import type { RuntimeLayoutApplyRun } from '../../terminal/layout/runtime-layout-apply'
import type { WindowOwnershipService } from '../../window-ownership/window-ownership'
import { OrcaRuntimeWithMainLayoutTabMoves } from './main-layout-session-tab-move'
import { splitTabKind, type SplitTabOpen } from './tab-split-open'

export abstract class OrcaRuntimeWithMainLayoutSplitTabs extends OrcaRuntimeWithMainLayoutTabMoves {
  /** The top runtime class builds it; read only after construction. */
  abstract readonly windowOwnership: WindowOwnershipService
  private readonly splitOpens = new Map<string, Promise<void>>()

  /** One at a time per workspace, so the next open finds the pane this one made. */
  openTabInSplit(
    tab: SplitTabOpen,
    split: TabSplit,
    run?: RuntimeLayoutApplyRun
  ): Promise<LayoutApplyReply> {
    const { workspace: key } = tab
    return runKeyedSerializedOperation(this.splitOpens, key, async () => {
      const workspace = this.mainLayoutWorkspace(key)
      const { groups } = this.windowOwnership
      const ws = groups.resolveLayoutWorkspace(key)
      const placement =
        workspace &&
        tabSplitPlacement({
          workspace,
          split,
          opens: splitTabKind(tab),
          activeGroupId: this.editorOpenGroupFor(key),
          newGroupId: randomUUID(),
          drawnTogether: (groupId, otherId) =>
            !ws || groups.ownerOfGroup(ws, groupId) === groups.ownerOfGroup(ws, otherId)
        })
      const reply = await this.applyLayoutCommand({ ...tab, ...placement }, run)
      const tabId = reply.ok ? reply.result.tabId : undefined
      if (tabId && placement && !placement.split) {
        const { frameSeq } = reply
        this.windowNotifierFor(key)?.focusEditorTab?.(tabId, key, { inPane: true, frameSeq })
      }
      return reply
    })
  }
}
