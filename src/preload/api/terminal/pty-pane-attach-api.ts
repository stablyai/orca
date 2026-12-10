import type { PaneAttach } from '../../../shared/terminal/pty/lifecycle/pane-attach-reply'
import type { PtyApi } from './pty-api'

export type PtyPaneAttachApi = {
  /** Layout-owner build: a main-owned pane's view attaches to main's terminal; never starts one. */
  attachPane: PaneAttach<Awaited<ReturnType<PtyApi['spawn']>>>
}
