import { CLAUDE_HOOK_HOST_ENV } from '../../../../shared/agent-launch/startup/claude-chat-entrypoint'
import { claudeConfigDirEnvPatch } from './claude-config-dir-pin'
import type { ClaudeStreamJsonLaunch } from '../../claude-stream-json-connection'
import { decodeStructuredAgentSessionOptionValue } from '../../../../shared/agent-session/options/selection/structured-agent-session-option-codec'
import type {
  ClaudeStructuredLaunch,
  ClaudeStructuredSdkOptions
} from './claude-structured-launch-resolution'
import type { ClaudeSession } from '../claude-structured-session-state'
import { claudePromptSuggestionPause } from '../claude-prompt-suggestion-pause'
import {
  claudeEffortLevel,
  restoredClaudeStructuredSessionOptions
} from './claude-structured-options'
import type { ClaudeCliFlagFact } from '../../cli-capabilities/claude-cli-flag-support'

/** Saved choices replace configured flags so the CLI receives each flag once. */
function withoutConfiguredFlag(
  options: ClaudeStructuredSdkOptions,
  flag: string
): ClaudeStructuredSdkOptions {
  if (!options.extraArgs || !Object.hasOwn(options.extraArgs, flag)) {
    return options
  }
  const { [flag]: _configured, ...extraArgs } = options.extraArgs
  return { ...options, extraArgs }
}

export type ClaudeStructuredSpawnOptions = {
  sdkOptions: ClaudeStructuredSdkOptions
  options: Map<string, string>
  /** Saved Fast must be applied before input when launch settings cannot carry it. */
  fastModeAtStart: boolean
  /** The chat was saved in Plan; a kept agent may still be in it. */
  savedPlan: boolean
} & Partial<Pick<ClaudeSession, 'cliFlag' | 'flagSettingsControl'>>

/** Pass SDK-valid saved choices through; let the installed CLI reject unsupported values. */
export function claudeStructuredSpawnOptions(input: {
  launch: Pick<ClaudeStructuredLaunch, 'options' | 'resumesTranscript'>
  saved: Readonly<Record<string, string>> | undefined
  effortFlag: ClaudeCliFlagFact
  flagSettingsControl: ClaudeCliFlagFact
}): ClaudeStructuredSpawnOptions {
  const saved = restoredClaudeStructuredSessionOptions(input.saved)
  const options = new Map<string, string>()
  let sdkOptions: ClaudeStructuredSdkOptions = { ...input.launch.options }
  let fastModeAtStart = false
  const model = saved.get('model')
  if (model !== undefined) {
    options.set('model', model)
    sdkOptions = { ...withoutConfiguredFlag(sdkOptions, 'model'), model }
  }
  const effort = saved.get('effort')
  // Without a proven flag, the first message's control applies saved effort where the CLI has one.
  const numericEffort = effort === undefined ? undefined : claudeEffortLevel(effort)
  if (effort !== undefined && numericEffort !== undefined && input.effortFlag === 'supported') {
    options.set('effort', effort)
    sdkOptions = { ...withoutConfiguredFlag(sdkOptions, 'effort'), effort: numericEffort }
  }
  const fastMode = saved.get('fastMode')
  if (fastMode !== undefined) {
    const decoded = decodeStructuredAgentSessionOptionValue('fastMode', fastMode)
    if (typeof decoded === 'boolean') {
      // New sessions may require Fast opt-in before input; explicit --settings must remain intact.
      if (
        (!decoded || input.launch.resumesTranscript) &&
        !Object.hasOwn(sdkOptions.extraArgs ?? {}, 'settings')
      ) {
        options.set('fastMode', fastMode)
        // Laid over the launch's own overlay: a tidy-up's turns every configured hook off there.
        const overlay = typeof sdkOptions.settings === 'object' ? sdkOptions.settings : {}
        sdkOptions.settings = { ...overlay, fastMode: decoded }
      } else if (input.flagSettingsControl !== 'unsupported') {
        options.set('fastMode', fastMode)
        fastModeAtStart = true
      }
    }
  }
  return {
    sdkOptions,
    options,
    fastModeAtStart,
    savedPlan: input.saved?.interactionMode === 'plan'
  }
}

/** Orca passes this flag only for a Full access chat; the agent's own arguments cannot carry it. */
export function claudeLaunchSkipsPermissions(
  options: Pick<ClaudeStructuredSdkOptions, 'extraArgs'>
): boolean {
  return Object.hasOwn(options.extraArgs ?? {}, 'dangerously-skip-permissions')
}

export function adoptClaudeStructuredSpawnOptions(
  session: Pick<
    ClaudeSession,
    | 'translator'
    | 'launchIntent'
    | 'fastModeAtStart'
    | 'savedPlan'
    | 'appliedInputOptions'
    | 'cliFlag'
    | 'flagSettingsControl'
    | 'promptSuggestionPause'
  >,
  spawn: ClaudeStructuredSpawnOptions
): void {
  const { extraArgs, permissionMode } = spawn.sdkOptions
  // A configured `--model` in the agent's arguments survives when the chat saved none.
  const configuredModel = typeof extraArgs?.model === 'string' ? extraArgs.model : undefined
  session.launchIntent = {
    model: spawn.sdkOptions.model ?? configuredModel,
    permissionMode: claudeLaunchSkipsPermissions(spawn.sdkOptions)
      ? 'bypassPermissions'
      : permissionMode
  }
  session.fastModeAtStart = spawn.fastModeAtStart
  session.savedPlan = spawn.savedPlan
  session.cliFlag = spawn.cliFlag
  session.flagSettingsControl = spawn.flagSettingsControl
  session.promptSuggestionPause = spawn.sdkOptions.promptSuggestions
    ? claudePromptSuggestionPause()
    : undefined
  const fastMode = spawn.options.get('fastMode')
  if (fastMode !== undefined && !spawn.fastModeAtStart) {
    session.appliedInputOptions.set('fastMode', fastMode)
  }
  const model = spawn.options.get('model')
  if (model !== undefined) {
    session.translator?.modelWritten(model)
  }
}

export function claudeStreamLaunch(
  launch: Pick<
    ClaudeStructuredLaunch,
    | 'pathToClaudeCodeExecutable'
    | 'configuredProgram'
    | 'prefixArgs'
    | 'options'
    | 'cwd'
    | 'env'
    | 'envToDelete'
    | 'claudeConfigDir'
  >,
  stockConnection: boolean
): ClaudeStreamJsonLaunch {
  return {
    stockClaudeCommand: stockConnection && launch.configuredProgram === undefined,
    pathToClaudeCodeExecutable: launch.pathToClaudeCodeExecutable,
    prefixArgs: launch.prefixArgs,
    options: launch.options,
    cwd: launch.cwd,
    env: {
      ...launch.env,
      [CLAUDE_HOOK_HOST_ENV]: '',
      // The saved account directory must override a conflicting environment overlay.
      ...claudeConfigDirEnvPatch(launch.claudeConfigDir, { env: launch.env })
    },
    ...(launch.envToDelete ? { envToDelete: launch.envToDelete } : {})
  }
}
