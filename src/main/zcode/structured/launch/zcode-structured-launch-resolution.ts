import { agentSessionProviderHandleChainHead } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { resolveStructuredAgentCommandAsync } from '../../../native-chat/agent-launch/structured-agent-command-resolution'
import type { StructuredAgentLaunchPartResolver } from '../../../runtime/agent-session/launch/structured-agent-launch-composition'
import {
  LEGACY_NATIVE_CHAT_VISUALS_DIR_ENV,
  NATIVE_CHAT_SCRATCH_DIR_ENV
} from '../../../native-chat/conversation-files/native-chat-visuals-delivery'
import { zcodeStructuredLaunchArgs } from './zcode-structured-launch-args'
import { resolveZcodeDesktopChat } from './zcode-windows-desktop'
import type {
  ZcodeLaunchModel,
  ZcodeStructuredLaunch
} from '../session-lifecycle/zcode-structured-session-state'

export const ZCODE_APP_SERVER_ARGS = ['app-server', '--stdio'] as const

export type ZcodeStructuredLaunchPartDeps = {
  resolveLaunchArgs: () => Promise<string[]> | string[]
}

/**
 * Parse a model option value (`providerId/modelId`) back into a session/create selection.
 * Values without the separator are not zcode selections and launch with zcode's own default.
 */
export function parseZcodeModelOption(value: string): ZcodeLaunchModel | null {
  const separator = value.indexOf('/')
  if (separator <= 0 || separator === value.length - 1) {
    return null
  }
  const providerId = value.slice(0, separator)
  const modelId = value.slice(separator + 1)
  return /^[a-z0-9:_-]+$/i.test(providerId) && /^[A-Za-z0-9._-]+$/.test(modelId)
    ? { providerId, modelId }
    : null
}

export function formatZcodeModelOption(model: { providerId: string; modelId: string }): string {
  return `${model.providerId}/${model.modelId}`
}

// Strip a parent desktop session's private callback and identity, not the user's provider profile.
const DESKTOP_SESSION_KEYS = [
  'ZCODE_SESSION_ID',
  'ZCODE_BASE_URL',
  'ZCODE_SERVER_AUTH_TOKEN',
  'ZCODE_PROJECT_ID',
  'ZCODE_WORKSPACE_ID',
  NATIVE_CHAT_SCRATCH_DIR_ENV,
  LEGACY_NATIVE_CHAT_VISUALS_DIR_ENV
]

export function zcodeStructuredLaunchPart(
  deps: ZcodeStructuredLaunchPartDeps
): StructuredAgentLaunchPartResolver<ZcodeStructuredLaunch> {
  return async (basis) => {
    const { record } = basis
    const env = { ...(await basis.environment()) }
    const homePath = env.HOME ?? env.USERPROFILE
    const settings = basis.commandSettings()
    const desktop = await resolveZcodeDesktopChat(
      settings,
      env,
      basis.launchEnv().ZCODE_PERSONAL_PROVIDER_CONFIG_FILE
    )
    if (desktop) {
      env.ZCODE_BUILTIN_PROVIDER_CONFIG_FILE = desktop.providers
    }
    const program =
      desktop ??
      (await resolveStructuredAgentCommandAsync('zcode', settings, {
        pathEnv: env.PATH ?? env.Path ?? null,
        ...(homePath ? { homePath } : {})
      }))
    const userArgs = zcodeStructuredLaunchArgs(await deps.resolveLaunchArgs())
    const head = agentSessionProviderHandleChainHead(record.providerHandleChain)
    const model = parseZcodeModelOption(record.options?.model ?? '')
    for (const key of DESKTOP_SESSION_KEYS) {
      delete env[key]
    }
    return {
      launch: {
        command: program.command,
        prefixArgs: program.prefixArgs,
        args: [...program.prefixArgs, ...userArgs, ...ZCODE_APP_SERVER_ARGS],
        permissionMode: basis.permissionMode ?? 'ask',
        model: model ? withSavedEffort(model, record.options?.effort) : null,
        resumeSessionId: head?.handle.nativeId ?? null,
        readOnly: basis.readOnly
      },
      env,
      inheritedEnvToDelete: DESKTOP_SESSION_KEYS,
      cliRuntimeCommand: program.command
    }
  }
}

function withSavedEffort(model: ZcodeLaunchModel, effort: string | undefined): ZcodeLaunchModel {
  return effort ? { ...model, reasoningLevel: effort } : model
}
