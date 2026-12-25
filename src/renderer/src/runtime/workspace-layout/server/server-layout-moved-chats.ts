import type { AppState } from '@/store/types'
import { wslMovedLocalChatIds } from '@/store/repos/wsl-moved-host-chat-copies'
import type { WorkspaceLayoutRecordsFrame } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import type { ServerLayoutFrameTranslator } from './server-layout-frame-ids'

/** The moved projects' chats this computer keeps: the server's frames must not draw their copies. */
export function keptChatIds(state: Pick<AppState, 'wslMovedProjects'>): ReadonlySet<string> {
  return wslMovedLocalChatIds(state.wslMovedProjects)
}

/** Redraws the server's workspaces when the list of chats kept here arrives after its frames drew. */
export function createMovedChatRebinder(
  translator: Pick<ServerLayoutFrameTranslator, 'keys' | 'rebind'>,
  initial: AppState['wslMovedProjects']
): (
  projects: AppState['wslMovedProjects'],
  receive: (frame: WorkspaceLayoutRecordsFrame) => void
) => void {
  let hidden = wslMovedLocalChatIds(initial)
  return (projects, receive) => {
    const next = wslMovedLocalChatIds(projects)
    if (next === hidden) {
      return
    }
    hidden = next
    for (const key of translator.keys()) {
      const frame = translator.rebind(key)
      if (frame) {
        receive(frame)
      }
    }
  }
}
