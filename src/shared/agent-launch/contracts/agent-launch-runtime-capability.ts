// Preserve spread order in protocol-version.ts; mobile recordings require direct imports rather than export *.

/** Negotiate host routing only with clients supporting both chat and terminal outcomes. Older clients retain worktree.create+startupAgent and require its terminal handle; silently routing those calls to chat breaks them. */
// v2 makes prompt delivery an outcome union and top-level warnings the only supported shape.
export const AGENT_LAUNCH_RUNTIME_CAPABILITY = 'agent.launch.v2' as const

// Optional identity support on agent.launch; mobile replay across replacement hosts requires the new method.
export const AGENT_LAUNCH_REPLAY_RUNTIME_CAPABILITY = 'agent.launch.replay.v1' as const

// Gate prompted launches: this host carries prompts outside typed startup lines to paste after readiness; older hosts inline them.
export const AGENT_LAUNCH_PROMPT_CARRY_RUNTIME_CAPABILITY = 'agent.launch.prompt-carry.v1' as const

// agent.launchReplay requires the ledger; older replacement hosts must reject the method.
export const AGENT_LAUNCH_REPLAY_REQUIRED_RUNTIME_CAPABILITY =
  'agent.launch.replay-required.v1' as const

// A client that reads `prompt.outcome: 'unconfirmed'` on a replayed launch. Without it, a launch
// whose host stopped mid-delivery replays as `agent_session_operation_unknown`, as it always has.
export const AGENT_LAUNCH_PROMPT_UNCONFIRMED_RUNTIME_CAPABILITY =
  'agent.launch.prompt-unconfirmed.v1' as const

// Host-advertised: reads `placement` and `presentation`, reports the placement in the receipt, and
// may publish the launch's tab before it admits the launch.
export const AGENT_LAUNCH_PLACEMENT_RUNTIME_CAPABILITY = 'agent.launch.placement.v1' as const

// Host-advertised: presentation reaches local chat and terminal creation, including CLI launches.
export const AGENT_LAUNCH_LOCAL_PRESENTATION_RUNTIME_CAPABILITY =
  'agent.launch.local-presentation.v1' as const

// Gate folder launch on this host capability plus folderWorkspace.create authorization; mobile scope lacks that permission.
export const AGENT_LAUNCH_CREATE_FOLDER_WORKSPACE_RUNTIME_CAPABILITY =
  'agent.launch.create-folder-workspace.v1' as const

// Client-advertised: unstarted tabs do not prove agent liveness; only these clients may see publication before spawn.
export const AGENT_LAUNCH_UNSTARTED_TAB_CLIENT_CAPABILITY = 'agent.launch.unstarted-tab.v1' as const

// Client-advertised: tab closure during startup is definite; older clients retain agent_session_operation_unknown.
export const AGENT_LAUNCH_TAB_CLOSED_CLIENT_CAPABILITY = 'agent.launch.tab-closed.v1' as const

export const AGENT_LAUNCH_CHOICES_CAPABILITY = 'settings.agent-launch.choices.v1' as const

export const AGENT_LAUNCH_SETTINGS_CAPABILITY = 'settings.agent-launch.v1' as const

// Host applies `chatOptions` to whichever surface it opens: seeded on a chat, flags on a terminal.
export const AGENT_LAUNCH_CHAT_OPTIONS_RUNTIME_CAPABILITY = 'agent.launch.chat-options.v1' as const

// Host accepts scoped terminal permission mutations, including Auto.
export const AGENT_LAUNCH_AUTO_PERMISSIONS_CAPABILITY =
  'settings.agent-launch.auto-permissions.v1' as const

// Host accepts explicit native-chat synchronization without changing older terminal-only mutations.
export const AGENT_LAUNCH_NATIVE_CHAT_PERMISSIONS_CAPABILITY =
  'settings.agent-launch.native-chat-permissions.v1' as const

// Host stores each agent's permission apart from its Arguments: accepts `permission` and
// `user-arguments` and publishes `agentPermission`. Older hosts keep the permission in the text.
export const AGENT_LAUNCH_PERMISSION_CHOICE_CAPABILITY = 'settings.agent-permission.v1' as const

// Host accepts `seed-permission`, applied only while the host is still at the product default.
export const AGENT_LAUNCH_PERMISSION_SEED_CAPABILITY = 'settings.agent-permission.seed.v1' as const

// Host-advertised: reads `surface`, the user's chat or terminal pick for one launch, and refuses an
// explicit chat it cannot open before creating anything. Older hosts strip the field.
export const AGENT_LAUNCH_SURFACE_RUNTIME_CAPABILITY = 'agent.launch.surface.v1' as const

// Host-advertised: accepts a Pi model/effort; hosts before the Pi launch catalog silently start Pi
// on its default.
export const AGENT_LAUNCH_PI_MODEL_RUNTIME_CAPABILITY = 'agent.launch.pi-model.v1' as const

// Host-advertised: supports DSH --model/--effort in Chat mode and refuses terminal launches.
export const AGENT_LAUNCH_DSH_MODEL_RUNTIME_CAPABILITY = 'agent.launch.dsh-model.v1' as const

// Host-advertised: supports OpenCode 2 --model/--effort in Chat mode and refuses terminal launches.
export const AGENT_LAUNCH_OPENCODE2_MODEL_RUNTIME_CAPABILITY =
  'agent.launch.opencode2-model.v1' as const

// Host-advertised: accepts a reserved chat ID in any Orca ID spelling; older hosts refuse one not
// spelled `<agent>_…`.
export const AGENT_LAUNCH_PLAIN_SESSION_ID_RUNTIME_CAPABILITY =
  'agent.launch.plain-session-id.v1' as const

// Host-advertised: a created workspace's receipt reports `setupTrustMismatch`, so a client that
// pinned setup can re-ask. Older hosts skip that setup without saying so.
export const AGENT_LAUNCH_SETUP_TRUST_MISMATCH_RUNTIME_CAPABILITY =
  'agent.launch.setup-trust-mismatch.v1' as const

// Host-advertised: starts the agent copy a launch's options name, or refuses one it lacks. Older
// hosts drop the copy and start its base agent.
export const AGENT_LAUNCH_AGENT_COPY_RUNTIME_CAPABILITY = 'agent.launch.agent-copy.v1' as const
// Host-advertised: delivers `prompt: { delivery: 'draft' }` on terminal outcomes and keeps
// structured chats at rest without submitting. Older hosts drop terminal drafts on agent.launch.
export const AGENT_LAUNCH_DRAFT_PROMPT_RUNTIME_CAPABILITY = 'agent.launch.draft-prompt.v1' as const

// The host checks an Antigravity effort against its own listing; older hosts drop levels outside the built-in list.
export const AGENT_LAUNCH_ANTIGRAVITY_LISTED_EFFORT_RUNTIME_CAPABILITY =
  'agent.launch.antigravity-listed-effort.v1' as const

// Host-advertised: customCliAgent.launch runs Settings → Agents custom CLI agents in a terminal.
export const AGENT_LAUNCH_CUSTOM_CLI_RUNTIME_CAPABILITY = 'agent.launch.custom-cli.v1' as const

// Host-advertised: customAcpAgent.launch opens Settings → Agents custom ACP agents in native chat.
export const AGENT_LAUNCH_CUSTOM_ACP_RUNTIME_CAPABILITY = 'agent.launch.custom-acp.v1' as const

// Host-advertised: a person's agent.launch chat without a model starts on the last one picked, as
// agentSession.createSupport says. Older hosts start it on the agent's own default.
export const AGENT_LAUNCH_LAST_PICK_RUNTIME_CAPABILITY = 'agent.launch.last-pick.v1' as const

export const AGENT_LAUNCH_RUNTIME_CAPABILITIES = [
  AGENT_LAUNCH_CHAT_OPTIONS_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_SETTINGS_CAPABILITY,
  AGENT_LAUNCH_CHOICES_CAPABILITY,
  AGENT_LAUNCH_AUTO_PERMISSIONS_CAPABILITY,
  AGENT_LAUNCH_NATIVE_CHAT_PERMISSIONS_CAPABILITY,
  AGENT_LAUNCH_PERMISSION_CHOICE_CAPABILITY,
  AGENT_LAUNCH_PERMISSION_SEED_CAPABILITY,
  AGENT_LAUNCH_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_REPLAY_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_REPLAY_REQUIRED_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_PROMPT_CARRY_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_PROMPT_UNCONFIRMED_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_PLACEMENT_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_LOCAL_PRESENTATION_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_CREATE_FOLDER_WORKSPACE_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_SURFACE_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_PI_MODEL_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_DSH_MODEL_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_OPENCODE2_MODEL_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_PLAIN_SESSION_ID_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_SETUP_TRUST_MISMATCH_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_AGENT_COPY_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_DRAFT_PROMPT_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_ANTIGRAVITY_LISTED_EFFORT_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_CUSTOM_CLI_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_CUSTOM_ACP_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_LAST_PICK_RUNTIME_CAPABILITY
] as const
