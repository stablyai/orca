// CLI commands for unattended per-project bot ensure, read-only trusted-app listing,
// and dual-end binding/session/worker inspection.
// Trusted-app enrollment, token rotation, and revocation are desktop-owner-only RPCs.
import { resolve } from 'node:path'
import * as z from 'zod'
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
  getRequiredStringFlag
} from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import type { RuntimeClient } from '../runtime/client'
import {
  formatBindingInspect,
  formatEnsureSummary,
  formatTrustedAppsList,
  readTrustedAppToken
} from './bot-trusted-app-format'

const HostCapabilitiesStatus = z.object({ capabilities: z.array(z.string()).optional() })

function parseOptionalAgent(value: string | undefined): BotAgent | undefined {
  if (value !== undefined && !isBotAgent(value)) {
    throw new RuntimeClientError('invalid_argument', `--agent is one of: ${BOT_AGENTS.join(', ')}`)
  }
  return value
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

export const BOT_TRUSTED_APP_HANDLERS: Record<string, CommandHandler> = {
  'bot trusted-app list': async ({ client, json }) => {
    const result = await callWithTrustedAppCapability<{ apps: TrustedBotAppSummary[] }>(
      client,
      'bots.trustedApps.list'
    )
    printResult(result, json, ({ apps }) => formatTrustedAppsList(apps))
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
