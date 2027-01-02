import { AGENT_SESSION_PERMISSION_OWN_RUNTIME_CAPABILITY } from '../options/permissions/agent-session-permission-modes-capability'
// Registered-agent hosts accept only their agentSession.agents inventory; offer agents beyond Claude/Codex only after negotiation.
// Clients advertising this can render those agents’ tabs; withhold extra-agent tabs from older clients to avoid empty panes.
export const STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY =
  'agent-session.structured.registered-agents.v1' as const
// Pi dialog rendering/answers require a capability beyond registered-agent support.
export const PI_STRUCTURED_DIALOGS_RUNTIME_CAPABILITY =
  'agent-session.structured.pi-dialogs.v1' as const
// Explicit surface holds let hosts stop children after the last visible surface closes, independently of transports.
export const STRUCTURED_AGENT_SESSION_HOLD_RUNTIME_CAPABILITY =
  'agent-session.structured.hold.v1' as const
// Gate session-history tab reveal: old hosts lack the method, and its refusal is indistinguishable from a real failure.
export const STRUCTURED_AGENT_SESSION_REVEAL_RUNTIME_CAPABILITY =
  'agent-session.structured.reveal.v1' as const
// Offer Regenerate name only to hosts implementing agentSession.regenerateName.
export const STRUCTURED_AGENT_SESSION_REGENERATE_NAME_RUNTIME_CAPABILITY =
  'agent-session.structured.regenerate-name.v1' as const
// Hosts before v2 keep user-typed titles on regenerateName; gate tab-menu regeneration on v2.
export const STRUCTURED_AGENT_SESSION_REGENERATE_TITLE_RUNTIME_CAPABILITY =
  'agent-session.structured.regenerate-name.v2' as const
// Save names only on rename-capable hosts; older hosts retain the local tab alias.
export const STRUCTURED_AGENT_SESSION_RENAME_RUNTIME_CAPABILITY =
  'agent-session.structured.rename.v1' as const
// Hosts with agentSession.adoptCodexThreadNames read names given in Codex itself.
export const CODEX_THREAD_NAMES_RUNTIME_CAPABILITY = 'agent-session.codex-thread-names.v1' as const
// Why: hosts before this advertise rename.v1 but refuse agentSession.rename from a phone.
export const AGENT_SESSION_PHONE_RENAME_RUNTIME_CAPABILITY =
  'agent-session.rename.phone.v1' as const
// Gate expectedName/expectedNameSource because older strict rename params reject unknown keys.
export const AGENT_SESSION_RENAME_EXPECTED_NAME_RUNTIME_CAPABILITY =
  'agent-session.rename.expected-name.v1' as const
// Older renderers can confirm only the exact name the app requested.
export const AGENT_SESSION_MCP_APP_TOOL_TARGET_CLIENT_CAPABILITY =
  'agent-session.mcp-app-tool-target.v1' as const
// A client that names chats without reading them (the paired CLI) asks for agentSession.rename alone.
export const AGENT_SESSION_RENAME_ONLY_CLIENT_CAPABILITY = 'agent-session.rename-only.v1' as const
// Negotiate resumeFrom before sending: old strict create schemas reject it, while unproven acceptance could silently start a blank chat.
export const STRUCTURED_AGENT_SESSION_RESUME_HISTORY_RUNTIME_CAPABILITY =
  'agent-session.structured.resume-history.v1' as const
// Hosts before this advertised resume-history.v1 without a Copilot transcript importer and refused at create.
export const STRUCTURED_AGENT_SESSION_COPILOT_RESUME_RUNTIME_CAPABILITY =
  'agent-session.structured.copilot-resume.v1' as const
// Alias-dependent actions need actual-source selected-path correspondence, absent on v1 hosts.
export const STRUCTURED_AGENT_SESSION_RESUME_LINKED_CWD_RUNTIME_CAPABILITY =
  'agent-session.structured.resume-linked-cwd.v1' as const
// Hosts without it refuse a conversation saved in a sub-folder of the workspace as another folder's.
export const STRUCTURED_AGENT_SESSION_RESUME_SUBFOLDER_CWD_RUNTIME_CAPABILITY =
  'agent-session.structured.resume-subfolder-cwd.v1' as const

// Gate savedOnly because old strict catalog params reject it; otherwise preload only agents with saved picks.
export const AGENT_SESSION_MODEL_CATALOG_SAVED_ONLY_RUNTIME_CAPABILITY =
  'agent-session.model-catalog.saved-only.v1' as const
// Gate relist because old strict catalog params reject it; without it a Refresh only reads again.
export const AGENT_SESSION_MODEL_CATALOG_RELIST_RUNTIME_CAPABILITY =
  'agent-session.model-catalog.relist.v1' as const

/** Strict create source identity is sent only after host negotiation. */
export const STRUCTURED_AGENT_SESSION_CLI_SOURCE_RUNTIME_CAPABILITY =
  'agent-session.structured.cli-source.v1' as const
// Only these hosts admit the conversation after its source terminal closes.
export const STRUCTURED_AGENT_SESSION_CLOSE_TERMINAL_FOR_CHAT_RUNTIME_CAPABILITY =
  'agent-session.structured.close-terminal-for-chat.v1' as const
// createSupport's resumeFrom: strict params on older hosts reject it, and they refuse only at create.
export const STRUCTURED_AGENT_SESSION_RESUME_WRITER_ADMISSION_RUNTIME_CAPABILITY =
  'agent-session.structured.resume-writer-admission.v1' as const
// Gate the availability stream because old decoders silently drop its opcode; fall back to client facts/createSupport on click.
export const STRUCTURED_AGENT_SESSION_AVAILABILITY_RUNTIME_CAPABILITY =
  'agent-session.structured.availability.v1' as const
// Why: hosts before this advertise availability.v1 but refuse agentSession.subscribeAvailability from a phone.
export const AGENT_SESSION_PHONE_AVAILABILITY_RUNTIME_CAPABILITY =
  'agent-session.availability.phone.v1' as const

// Progress-aware readers renew on listingInProgress before their wait expires.
export const AGENT_SESSION_MODEL_CATALOG_PROGRESS_CAPABILITY =
  'agent-session.model-catalog.progress.v1' as const

export const AGENT_SESSION_COHERENT_MODEL_CATALOG_CAPABILITY =
  'agent-session.coherent-model-catalog.v1' as const

// Older renderers can reuse a chat's listing to build terminal arguments.
export const AGENT_SESSION_CODEX_PROVIDER_MODELS_CLIENT_CAPABILITY =
  'agent-session.codex-provider-models.v1' as const

// Older hosts reject unknown catalog keys; this observation never writes a chat option.
export const AGENT_SESSION_MODEL_EFFORT_DISCOVERY_CAPABILITY =
  'agent-session.model-catalog.model-efforts.v1' as const

export const AGENT_SESSION_COMMANDS_ON_REQUEST_CAPABILITY =
  'agent-session.commands-on-request.v1' as const

export const STRUCTURED_AGENT_SESSION_SURFACE_RUNTIME_CAPABILITIES = [
  AGENT_SESSION_COMMANDS_ON_REQUEST_CAPABILITY,
  AGENT_SESSION_PERMISSION_OWN_RUNTIME_CAPABILITY,
  AGENT_SESSION_COHERENT_MODEL_CATALOG_CAPABILITY,
  AGENT_SESSION_MODEL_EFFORT_DISCOVERY_CAPABILITY,
  STRUCTURED_AGENT_SESSION_HOLD_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_REVEAL_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY,
  PI_STRUCTURED_DIALOGS_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_RESUME_HISTORY_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_COPILOT_RESUME_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_RESUME_LINKED_CWD_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_RESUME_SUBFOLDER_CWD_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_CLI_SOURCE_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_CLOSE_TERMINAL_FOR_CHAT_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_RESUME_WRITER_ADMISSION_RUNTIME_CAPABILITY,
  AGENT_SESSION_MODEL_CATALOG_SAVED_ONLY_RUNTIME_CAPABILITY,
  AGENT_SESSION_MODEL_CATALOG_RELIST_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_AVAILABILITY_RUNTIME_CAPABILITY,
  AGENT_SESSION_PHONE_AVAILABILITY_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_REGENERATE_NAME_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_REGENERATE_TITLE_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_RENAME_RUNTIME_CAPABILITY,
  CODEX_THREAD_NAMES_RUNTIME_CAPABILITY,
  AGENT_SESSION_PHONE_RENAME_RUNTIME_CAPABILITY,
  AGENT_SESSION_RENAME_EXPECTED_NAME_RUNTIME_CAPABILITY
] as const
