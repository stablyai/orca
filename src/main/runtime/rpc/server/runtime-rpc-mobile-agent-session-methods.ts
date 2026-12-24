/** The structured agent-session methods (and chat attachment uploads) a phone may call; spread into the execution-host routes. */
export const MOBILE_AGENT_SESSION_RPC_METHODS = [
  'agentSession.createSupport',
  // The host's agents and what each can do: the phone's "Fork from this response" reads it.
  'agentSession.agents',
  'agentSession.create',
  'agentSession.ensure',
  'agentSession.reveal',
  'agentSession.send',
  'agentSession.cancel',
  // Continue a turn Orca's own stop cut off; phones gate on agent-session.continue-interrupted.phone.v1.
  'agentSession.continueInterrupted',
  'agentSession.queuedMessageSend',
  'agentSession.queuedMessageDelete',
  'agentSession.queuedMessageMove',
  'agentSession.queuedMessageUpdate',
  'agentSession.queuedMessageEditHold',
  'agentSession.queuedMessagesResume',
  'agentSession.queuedMessagesSendAll',
  'agentSession.close',
  // Delete chat in an agent's Chats; phones gate on agent-session.delete.phone.v1.
  'agentSession.delete',
  // Rename in the session menu; phones gate on agent-session.rename.phone.v1.
  'agentSession.rename',
  'agentSession.respondToApproval',
  'agentSession.respondToQuestion',
  'agentSession.setOption',
  'agentSession.setTargetSelection',
  'agentSession.handoffStatus',
  'agentSession.options',
  'agentSession.modelCatalog',
  'agentSession.conversationCommand',
  // Gated on the phone by agent-session.thread-goal.phone.v1.
  'agentSession.threadGoal',
  'agentSession.commands',
  // The `/mcp` sheet; phones offer it where the host advertises agent-session.mcp.v1.
  'agentSession.mcp',
  // `/usage` in a Codex chat; phones offer it where the host advertises agent-session.account-usage.phone.v1.
  'agentSession.accountUsage',
  'agentSession.history',
  'agentSession.currentRequests',
  'agentSession.subscribe',
  'agentSession.unsubscribe',
  // Whether the phone's chat is on screen; gated on agent-session.live-text-viewer.v1.
  'agentSession.liveTextShown',
  // Every session's status on one stream: the phone's chat reads the host's "Stopping…" from it.
  'agentSession.subscribeStatus',
  // Cached chat-program availability on one stream; gated on agent-session.availability.phone.v1.
  'agentSession.subscribeAvailability',
  // One visual from the chat's own scratch folder, for the transcript's `::orca-visual` lines.
  'agentSession.readVisual',
  // An image that visual names by path, inlined by the phone.
  'agentSession.readVisualImage',
  // One item whole, for "Show full output" and "Show full message".
  'agentSession.item',
  // Whether the host recorded a send, for one the phone lost track of; gated on agent-session.send-recorded.v1.
  'agentSession.sendRecorded',
  // Indexed lookup for accepted operations older than the currently loaded history window.
  'agentSession.earlierOperations',
  // "Rewind to here"; phones offer it only where AGENT_SESSION_PHONE_REWIND_RUNTIME_CAPABILITY says so.
  'agentSession.rewind',
  // File-checkpoint availability for "Rewind files too"; gated on AGENT_SESSION_REWIND_FILES_RUNTIME_CAPABILITY.
  'agentSession.rewindCheckpoint',
  // History's interrupted-chats banner and its Resume all; phones gate on agent-session.restart-resume.phone.v1.
  'agentSession.restartResumable',
  'agentSession.restartContinue',
  // A paired window waits on the host's own launch continuation before offering the rest.
  'agentSession.restartLaunchSettled',
  'agentSession.restartResumableDismiss',
  // "Don't continue" and "Auto-continue on reset" on a usage-limit row the host manages at its reset.
  'agentSession.cancelUsageLimitContinue',
  'agentSession.resumeUsageLimitContinue',
  // Skip on a Codex async question card; phones offer it where the host advertises it.
  'agentSession.skipAsyncQuestions',
  // A file the phone attaches to a chat, stored on this host; the agent sees only the host path.
  'agentSessionAttachment.uploadStart',
  'agentSessionAttachment.uploadAppend',
  'agentSessionAttachment.uploadCommit',
  'agentSessionAttachment.uploadAbort',
  // Stored images back as previews when the phone has no copy of its own.
  'agentSessionAttachment.read',
  'agentSessionAttachment.readTextChunk',
  // No-ops on a current host; kept until MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION passes the
  // mobile builds that still call them.
  'agentSession.hold',
  'agentSession.release'
] as const

/** Phone callers that list or answer a live approval or question. */
export const MOBILE_AGENT_PROMPT_RPC_METHODS = [
  'agentPrompt.listPending',
  'agentPrompt.respond'
] as const
