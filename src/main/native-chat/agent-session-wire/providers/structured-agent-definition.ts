// Agent modules declare definitions; the runtime registry owns shared lookup instead of agent-name branches.

import type { AgentSessionCapabilities } from '#shared/agent-session/capabilities/agent-session-capabilities'
import type { AgentSessionStoredAgent } from '#shared/agent-session/lifecycle/records/agent-session-stored-agent'
import type { AgentSessionModelOption } from '#shared/agent-session/options/model-catalog/agent-session-model-option'
import type { AgentSessionAccountHome } from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentChatPermissionMode } from '#shared/agent-launch/permissions/agent-chat-permission-mode'

export type StructuredAgentListedSelection = (
  saved: Readonly<Record<string, string>>,
  listed: readonly Pick<
    AgentSessionModelOption,
    'id' | 'label' | 'efforts' | 'effortsKnown' | 'supportsFastMode'
  >[]
) => Record<string, string> | null

export type StructuredAgentSwitchedEffort = (
  recorded: string,
  row: Pick<AgentSessionModelOption, 'efforts' | 'effortsKnown' | 'levelVariants'>
) => string | undefined

export type StructuredAgentInstructionsReplacedAfterOpen = 'resume' | 'shared'

export type StructuredAgentInstructionsPolicy = Pick<
  StructuredAgentDefinition,
  'instructionsEachStart' | 'instructionsReplacedAfterOpen'
>

export type StructuredAgentDefinition = AgentSessionStoredAgent & {
  capabilities: AgentSessionCapabilities
  /** Starts queue-only until the running agent confirms mid-turn steering support. */
  liveSteering?: true
  /** Display name for custom/dynamic agents not in the built-in catalog. */
  displayName?: string
  /** Optional HTTPS URL or compact SVG data URL advertised for dynamic/custom agents. */
  iconUrl?: string
  /** True when `iconUrl` is a monochrome mark that should invert in dark mode. */
  iconMonochrome?: true
  /** Permission modes offered by dynamic/custom agents. */
  permissionModes?: readonly AgentChatPermissionMode[]
  /** True for user- or plugin-defined custom ACP connectors. */
  custom?: true
  /** Every start gives the agent its session's current standing instructions, a reopened
   *  conversation included; otherwise a reopened one keeps those it began with. */
  instructionsEachStart: boolean
  /** Whether a later launch can replace a running chat's opening prompt: `'resume'` when only this
   *  chat's own resumed launch can replace it (Claude, on compaction or non-snapshot resume),
   *  `'shared'` when another chat's launch in the same folder can replace it via a shared context
   *  file (Hermes `.hermes.md`, Goose `.goosehints`, Gemini `GEMINI.md`). Absent: fixed per open. */
  instructionsReplacedAfterOpen?: StructuredAgentInstructionsReplacedAfterOpen
  /** Whether the agent starts its own turn on background exit: `guaranteed` skips Orca wakes;
   *  `fallback` lets the agent wake itself first and wakes via Orca only if no turn starts;
   *  `none` never starts one by default. Absent means unproven. */
  wakesOnBackgroundExit?: 'guaranteed' | 'fallback' | 'none'
  /** Absent means Orca never supplies this agent’s managed runtime. */
  managedRuntime?: () => boolean
  /** Whether a chat pinned to `home` runs a program the host has rather than the managed runtime. */
  runsHostProgram?: (home: AgentSessionAccountHome) => boolean
  /** Chats pinned to `home` run on the host program's own login. */
  usesOwnLogin?: (home: AgentSessionAccountHome) => boolean
  restingOptions: {
    acceptsKey: (key: string) => boolean
    /** Null means no fallback catalog. */
    fallbackModels: () => AgentSessionModelOption[] | null
    /** Unpicked effort follows the model default, matching running-child reports. */
    effortDefaultsToModel: boolean
    /** Saved options as the chat's listing names them; null when it names them as saved. */
    listedSelection?: StructuredAgentListedSelection
    /** Send a saved model#variant as one choice even when the picker shows two controls. */
    chatModelSplitsVariant?: true
    /** The model a resume cursor names; cold resume restores it. */
    recordedModel?: (cursor: string | undefined) => string | undefined
    /** The level a chat runs once it leaves the recorded model for another listed row. */
    switchedEffort?: StructuredAgentSwitchedEffort
  }
}

/** Accounts represented by a single config directory. */
export type DirectoryAccountAgentDefinition = StructuredAgentDefinition & {
  accountHomeVariable: string
}
