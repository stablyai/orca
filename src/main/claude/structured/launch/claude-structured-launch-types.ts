import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { ClaudeStructuredAuthPolicy } from '../../../claude-accounts/runtime-auth/claude-structured-auth-policy'
import type { ClaudeEnvDeps } from './claude-structured-child-env'
import type { Options as ClaudeAgentSdkOptions } from '@anthropic-ai/claude-agent-sdk'
import type { ClaudeAccountRecipe } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-acquired-account'
import type { ReadOnlySessionMode } from '../../../bots/bot-look-around-policy'
import type {
  ClaudeCliFlagCheck,
  ClaudeCliFlagSupport
} from '../../cli-capabilities/claude-cli-flag-support'
import type { claudeBotSessionOptions } from './claude-bot-session-options'
import type { ClaudePermissionOptions } from './claude-structured-permission-options'

export type ClaudeStructuredSdkOptions = Pick<
  ClaudeAgentSdkOptions,
  | 'includePartialMessages'
  | 'systemPrompt'
  | 'settingSources'
  | 'supportedDialogKinds'
  | 'perTaskStopAffordance'
  | 'additionalDirectories'
  | 'plugins'
  | 'model'
  | 'effort'
  | 'allowDangerouslySkipPermissions'
  | 'settings'
  | 'sessionId'
  | 'resume'
  | 'resumeSessionAt'
  | 'forkSession'
> &
  ClaudePermissionOptions & { promptSuggestions?: boolean } & Awaited<
    ReturnType<typeof claudeBotSessionOptions>
  >

export type ClaudeStructuredLaunchPartDeps = {
  resolvePinnedAccountId?: (record: AgentSessionRecord) => string | undefined
  resolveLaunchArgs: () => Promise<string[]> | string[]
  resolveCommand?: ClaudeEnvDeps['resolveCommand']
  /** Explicit policy identifies the account for sign-in errors; use claudeStructuredAuthPolicyForSettings. */
  resolveAuthPolicy: () => Promise<ClaudeStructuredAuthPolicy> | ClaudeStructuredAuthPolicy
  /** This host's setting for Claude's Artifact tool, read at each spawn; absent means off. */
  artifactTool?: () => boolean
  /** Host attachment store outside the workspace, granted to the agent at launch. */
  attachmentDirectory?: string
  /** Omit version-gated flags when support cannot be checked. */
  cliFlags?: Pick<ClaudeCliFlagSupport, 'check'>
  /** This host's setting for suggested next prompts, read at each spawn; absent means off. */
  promptSuggestions?: () => boolean
  /** This host's opt-in to background compaction, read at each spawn. */
  backgroundCompaction?: () => boolean
  /** Whether Claude wrote a transcript for this id; defaults to the transcript resolver. */
  hasTranscript?: (input: {
    providerSessionId: string
    claudeConfigDir: string
  }) => Promise<boolean>
}

export type ClaudeStructuredLaunch = {
  /** Always Orca's resolved user CLI: the SDK's bundled binaries are excluded from the install. */
  pathToClaudeCodeExecutable: string
  prefixArgs?: readonly string[]
  /** The launch carries grants this run issued; it keeps today's launch and is never relayed. */
  appBoundGrants?: true
  account?: ClaudeStructuredInvocation['account']
  options: ClaudeStructuredSdkOptions
  cwd: string
  env?: Record<string, string>
  envToDelete?: readonly string[]
  /** Runs with the final cwd and env just before a new agent spawns; never on reattach. */
  beforeSpawn?: (cwd: string, env: Record<string, string>) => Promise<void>
  claudeConfigDir: string
  accountRecipe?: ClaudeAccountRecipe
  providerSessionId: string
  /** The previous head leaf, carried into the publication link; never a resume argument. */
  resumeLeafUuid: string | null
  /** Whether this launch resumes an existing Claude transcript. */
  resumesTranscript: boolean
  /** Version-gated flag and control support of the CLI this launch runs. */
  cliFlag: ClaudeCliFlagCheck
  /** Chain identity is independent of whether a transcript exists to resume. */
  continuesChain: boolean
  /** The name of the program the user's Command runs, never its arguments; absent for the stock CLI. */
  configuredProgram?: string
  /** Chain head replaced by this rewind fork. */
  forkedFromKey?: string
  /** The session may only read; its permission requests are refused, never prompted. */
  readOnly?: ReadOnlySessionMode | null
  /** Host opt-in for Claude's native `precomputeCompactionEnabled` flag; false disables it at spawn,
   *  true enables it after startup settings unless a non-flag Claude settings source opted out. */
  backgroundCompaction?: boolean
}

export type ClaudeStructuredInvocation = {
  command: string
  prefixArgs: string[]
  env: Record<string, string>
  account: 'managed' | 'system'
}
