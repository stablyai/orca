import type { Options as ClaudeAgentSdkOptions } from '@anthropic-ai/claude-agent-sdk'
import type { ClaudeAccountRecipe } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-acquired-account'
import type { BotProviderSessionResolver } from '../../../bots/bot-provider-session-binding'
import type { ReadOnlySessionMode } from '../../../bots/bot-look-around-policy'
import type { ClaudeRelayBotProviderBinding } from '../../relay/claude-relay-kept-mode'
import type { ClaudeStructuredAuthPolicy } from '../../../claude-accounts/runtime-auth/claude-structured-auth-policy'
import type {
  ClaudeCliFlagCheck,
  ClaudeCliFlagSupport
} from '../../cli-capabilities/claude-cli-flag-support'
import type { claudeBotSessionOptions } from './claude-bot-session-options'
import type { ClaudeEnvDeps } from './claude-structured-child-env'
import type { ClaudePermissionOptions } from './claude-structured-permission-options'

export type ClaudeStructuredSdkOptions = Pick<
  ClaudeAgentSdkOptions,
  | 'includePartialMessages'
  | 'systemPrompt'
  | 'settingSources'
  | 'supportedDialogKinds'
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

export type ClaudeStructuredInvocation = {
  command: string
  prefixArgs: string[]
  env: Record<string, string>
  account: 'managed' | 'system'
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
  /** Strip Claude's entrypoint env var so provider-backed Bot CLIs resolve their own entrypoint. */
  omitClaudeEntrypoint?: true
  /** Bot provider binding identity stamped in relay keep notes and checked before reattaching. */
  botProviderBinding?: ClaudeRelayBotProviderBinding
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
}

export type ClaudeStructuredLaunchPartDeps = {
  resolveLaunchArgs: () => Promise<string[]> | string[]
  resolveCommand?: ClaudeEnvDeps['resolveCommand']
  /** Explicit policy identifies the account for sign-in errors; use claudeStructuredAuthPolicyForSettings. */
  resolveAuthPolicy: () => Promise<ClaudeStructuredAuthPolicy> | ClaudeStructuredAuthPolicy
  /** Host attachment store outside the workspace, granted to the agent at launch. */
  attachmentDirectory?: string
  /** Omit version-gated flags when support cannot be checked. */
  cliFlags?: Pick<ClaudeCliFlagSupport, 'check'>
  /** This host's setting for suggested next prompts, read at each spawn; absent means off. */
  promptSuggestions?: () => boolean
  /** Whether Claude wrote a transcript for this id; defaults to the transcript resolver. */
  hasTranscript?: (input: {
    providerSessionId: string
    claudeConfigDir: string
  }) => Promise<boolean>
  /** Independent Bot provider launch plan; returns null for host_default bots and non-bot sessions. */
  resolveBotProviderLaunch?: BotProviderSessionResolver
}
