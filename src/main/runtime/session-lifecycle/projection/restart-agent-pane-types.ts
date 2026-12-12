export type AgentPaneRestartRefusal =
  /** Not a live terminal of this host's own (an SSH relay or another server's pane). */
  | 'not_local'
  /** A client viewing the pane would be left on a dead pane by an older Orca. */
  | 'viewer_cannot_follow'
  | 'no_resume_command'
  | 'busy'
  | 'project_agent_access_denied'
  /** The saved layout gives the pane to another terminal or lacks its tab: the binding retire after
   *  the stop would refuse, leaving no replacement. */
  | 'saved_layout_differs'
  /** The stop was sent but its exit unconfirmed: the terminal may still end, with no replacement. */
  | 'stop_failed'
  /** Stopped, but no new terminal took the pane: it is left as a slept pane, so its next view
   *  starts it afresh and resumes the conversation. */
  | 'create_failed'

export type AgentPaneRestartResult =
  | { ok: true; ptyId: string; keptOldAccount?: true; followupAccepted?: Promise<boolean> }
  | { ok: false; reason: AgentPaneRestartRefusal }
