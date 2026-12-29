// CLI commands for trusted local app enrollment, unattended per-project bot ensure,
// and dual-end binding/session/worker inspection.
import { resolve } from 'node:path'
import * as z from 'zod'
import {
  readInjectedAgentSessionId,
  readInjectedBotToken
} from '#shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { BOTS_TRUSTED_APP_ENSURE_RUNTIME_CAPABILITY } from '#shared/bot-runtime-capabilities'
import { BOT_AGENTS, isBotAgent, type BotAgent } from '#shared/bot-types'
import type {
  BotBindingInspectResult,
  BotTrustedEnsureResult,
  TrustedBotAppSummary
} from '#shared/bots/bot-trusted-app'
import type { CommandHandler } from '../dispatch/dispatch'
import {
  getOptionalStringFlag,
  getPresentStringFlag,
  getRepeatedStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import type { RuntimeClient } from '../runtime/client'
import {
  formatBindingInspect,
  formatEnsureSummary,
  formatTrustedAppsList,
  readTrustedAppToken,
  writeTrustedAppTokenFile
} from './bot-trusted-app-format'

const HostCapabilitiesStatus = z.object({ capabilities: z.array(z.string()).optional() })

function parseOptionalAgent(value: string | undefined): BotAgent | undefined {
  if (value !== undefined && !isBotAgent(value)) {
    throw new RuntimeClientError('invalid_argument', `--agent is one of: ${BOT_AGENTS.join(', ')}`)
  }
  return value
}

function callerProvenance(): { callerSessionId?: string; botToken?: string } {
  const callerSessionId = readInjectedAgentSessionId()
  const botToken = readInjectedBotToken()
  return {
    ...(callerSessionId ? { callerSessionId } : {}),
    ...(botToken ? { botToken } : {})
  }
}

function callWithTrustedAppCapability<TResult>(
  client: RuntimeClient,
  method: string,
  params?: Record<string, unknown>
) {
  return client.call<TResult>(method, params, {
    requestSelection: {
      paramsForStatus: (raw) => {
        const status = HostCapabilitiesStatus.safeParse(raw)
        if (!status.success) {
          throw new RuntimeClientError(
            'invalid_runtime_response',
            'The Orca host returned an invalid status response.'
          )
        }
        if (!status.data.capabilities?.includes(BOTS_TRUSTED_APP_ENSURE_RUNTIME_CAPABILITY)) {
          throw new RuntimeClientError(
            'incompatible_runtime',
            'This Orca runtime does not support trusted-app bot ensure yet. Update Orca and try again.'
          )
        }
        return params
      }
    }
  })
}

type RegisterRpcResponse =
  | {
      status: 'approval_required'
      appId: string
      displayName: string
      allowedNamespaces: string[]
      allowedPresetIds?: string[]
      confirmationFingerprint: string
      message: string
    }
  | {
      status: 'registered' | 'updated'
      app: TrustedBotAppSummary
      appToken?: string
    }

export const BOT_TRUSTED_APP_HANDLERS: Record<string, CommandHandler> = {
  'bot trusted-app trust': async ({ flags, client, cwd, json }) => {
    const appId = getRequiredStringFlag(flags, 'app')
    const displayName = getRequiredStringFlag(flags, 'name')
    const allowedNamespaces = getRepeatedStringFlag(flags, 'namespace')
    const allowedPresetIds = getRepeatedStringFlag(flags, 'preset-id')
    const defaultAgent = parseOptionalAgent(getOptionalStringFlag(flags, 'agent'))
    const approvalFingerprint = getOptionalStringFlag(flags, 'confirm')
    const tokenOutFile = getOptionalStringFlag(flags, 'token-out-file')
    const result = await callWithTrustedAppCapability<RegisterRpcResponse>(
      client,
      'bots.trustedApps.register',
      {
        appId,
        displayName,
        ...(allowedNamespaces.length > 0 ? { allowedNamespaces } : {}),
        ...(allowedPresetIds.length > 0 ? { allowedPresetIds } : {}),
        ...(defaultAgent ? { defaultAgent } : {}),
        ...(approvalFingerprint ? { approvalFingerprint } : {}),
        ...(flags.has('rotate-token') ? { rotateToken: true } : {}),
        ...callerProvenance()
      }
    )

    if (result.result.status !== 'approval_required' && result.result.appToken && tokenOutFile) {
      const tokenPath = await writeTrustedAppTokenFile(
        resolve(cwd, tokenOutFile),
        result.result.appToken
      )
      const { appToken: _redacted, ...rest } = result.result
      printResult(
        { ...result, result: { ...rest, tokenWrittenTo: tokenPath } },
        json,
        (val) =>
          `Trusted "${val.app.displayName}" (${val.app.appId}). Capability token written to ${val.tokenWrittenTo}.`
      )
      return
    }

    printResult(result, json, (value) => {
      if (value.status === 'approval_required') {
        return value.message
      }
      const tokenNote = value.appToken
        ? `\n  App token (shown once, store securely): ${value.appToken}`
        : '\n  Existing app token preserved.'
      return `Trusted "${value.app.displayName}" (${value.app.appId}) for [${value.app.allowedNamespaces.join(', ')}].${tokenNote}`
    })
  },

  'bot trusted-app list': async ({ client, json }) => {
    const result = await callWithTrustedAppCapability<{ apps: TrustedBotAppSummary[] }>(
      client,
      'bots.trustedApps.list'
    )
    printResult(result, json, ({ apps }) => formatTrustedAppsList(apps))
  },

  'bot trusted-app revoke': async ({ flags, client, json }) => {
    const appId = getRequiredStringFlag(flags, 'app')
    const result = await callWithTrustedAppCapability<{ revoked: boolean }>(
      client,
      'bots.trustedApps.revoke',
      { appId, ...callerProvenance() }
    )
    printResult(result, json, ({ revoked }) =>
      revoked ? `Revoked trusted app "${appId}".` : `Trusted app "${appId}" was not registered.`
    )
  },

  'bot trusted-app rotate-token': async ({ flags, client, cwd, json }) => {
    const appId = getRequiredStringFlag(flags, 'app')
    const tokenOutFile = getOptionalStringFlag(flags, 'token-out-file')
    const result = await callWithTrustedAppCapability<{
      app: TrustedBotAppSummary
      appToken: string
    }>(client, 'bots.trustedApps.rotateToken', { appId, ...callerProvenance() })
    if (tokenOutFile) {
      const tokenPath = await writeTrustedAppTokenFile(
        resolve(cwd, tokenOutFile),
        result.result.appToken
      )
      printResult(
        { ...result, result: { app: result.result.app, tokenWrittenTo: tokenPath } },
        json,
        (val) => `Rotated token for "${val.app.appId}" and wrote it to ${val.tokenWrittenTo}.`
      )
      return
    }
    printResult(
      result,
      json,
      (val) =>
        `Rotated token for "${val.app.appId}".\n  New app token (shown once): ${val.appToken}`
    )
  },

  'bot ensure': async ({ flags, client, cwd, json }) => {
    const appId = getRequiredStringFlag(flags, 'app')
    const externalKey = getRequiredStringFlag(flags, 'external-key')
    const appToken = await readTrustedAppToken(flags, cwd)
    const presetArg = getOptionalStringFlag(flags, 'preset')
    const presetPath = presetArg ? resolve(cwd, presetArg) : undefined
    const expectedPresetDigest = getOptionalStringFlag(flags, 'preset-digest')
    const name = getOptionalStringFlag(flags, 'name')
    const agent = parseOptionalAgent(getOptionalStringFlag(flags, 'agent'))
    const projectId = getOptionalStringFlag(flags, 'project-id')
    const projectName = getOptionalStringFlag(flags, 'project-name')
    const result = await callWithTrustedAppCapability<BotTrustedEnsureResult>(
      client,
      'bots.trustedApps.ensureBot',
      {
        appId,
        appToken,
        externalKey,
        ...(projectId ? { projectId } : {}),
        ...(projectName ? { projectName } : {}),
        ...(name ? { name } : {}),
        ...(agent ? { agent } : {}),
        ...(presetPath ? { presetPath } : {}),
        ...(expectedPresetDigest ? { expectedPresetDigest } : {}),
        ...(flags.has('no-home-chat') ? { ensureHomeChat: false } : {})
      }
    )
    printResult(result, json, formatEnsureSummary)
  },

  'bot binding show': async ({ flags, client, json }) => {
    const appId = getPresentStringFlag(flags, 'app')
    const externalKey = getPresentStringFlag(flags, 'external-key')
    const bot = getPresentStringFlag(flags, 'bot')
    if (!bot && (!appId || !externalKey)) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Pass either --bot <id|name> or both --app <id> and --external-key <key>.'
      )
    }
    const result = await callWithTrustedAppCapability<BotBindingInspectResult>(
      client,
      'bots.trustedApps.inspectBinding',
      {
        ...(appId ? { appId } : {}),
        ...(externalKey ? { externalKey } : {}),
        ...(bot ? { bot } : {}),
        ...(flags.has('ensure-home-chat') ? { ensureHomeChat: true } : {})
      }
    )
    printResult(result, json, formatBindingInspect)
  },

  'bot binding list': async ({ flags, client, json }) => {
    const appId = getOptionalStringFlag(flags, 'app')
    const result = await callWithTrustedAppCapability<{
      bindings: { binding: BotTrustedEnsureResult['binding']; bot: BotTrustedEnsureResult['bot'] }[]
    }>(client, 'bots.trustedApps.listBindings', appId ? { appId } : {})
    printResult(result, json, ({ bindings }) =>
      bindings.length === 0
        ? 'No bound project bots.'
        : bindings
            .map(
              ({ binding, bot }) =>
                `${binding.appId}  ${binding.externalKey}  ->  ${bot.name} (${bot.id}, ${bot.agent})`
            )
            .join('\n')
    )
  }
}
