// Agent modules declare definitions; the runtime registry owns shared lookup instead of agent-name branches.

import type { AgentSessionCapabilities } from '../../../../shared/agent-session/capabilities/agent-session-capabilities'
import type { AgentSessionStoredAgent } from '../../../../shared/agent-session/lifecycle/records/agent-session-stored-agent'
import type { AgentSessionModelOption } from '../../../../shared/agent-session/options/model-catalog/agent-session-model-option'
import type { AgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'

export type StructuredAgentListedSelection = (
  saved: Readonly<Record<string, string>>,
  listed: readonly Pick<AgentSessionModelOption, 'id' | 'efforts'>[]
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
  /** Every start gives the agent its session's current standing instructions, a reopened
   *  conversation included; otherwise a reopened one keeps those it began with. */
  instructionsEachStart: boolean
  /** When `instructionsEachStart` is false, whether a later launch can replace the conversation's
   *  opening prompt (for example at compaction or on a backend without prompt snapshots): `'resume'`
   *  when only this chat's own resumed launch can replace it (Claude), `'shared'` when another
   *  chat's launch in the same folder can too (Hermes `.hermes.md`). Absent: the opening stays fixed. */
  instructionsReplacedAfterOpen?: StructuredAgentInstructionsReplacedAfterOpen
  /** Whether the agent starts its own turn on background exit: `guaranteed` skips Orca wakes;
   *  `fallback` lets the agent wake itself first and wakes via Orca only if no turn starts. */
  wakesOnBackgroundExit?: 'guaranteed' | 'fallback'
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
