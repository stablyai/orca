import { join } from 'node:path'
import type { AgentSessionModelOption } from '#shared/agent-session/options/model-catalog/agent-session-model-option'
import type {
  AcpCommandModelDiscovery,
  AcpSessionModelDiscovery
} from '../../acp/discovery/acp-model-discovery-policy'
import { isPlainRecord } from '#shared/validation/plain-record'
import {
  agentArgTerminatorIndex,
  removeAgentArgOption
} from '#shared/agent-session/options/launch/agent-session-option-agent-args'
import { resolveProviderChildEnv } from '../../provider-process/provider-process-launch'
import {
  agyDiscoveryFolder,
  agyDiscoveryHomeArgs,
  prepareAgyInstalledModelsHome
} from './agy-discovery-home'
import { antigravityUserHome } from '../chat/antigravity-chat-user-skills'
import {
  savedChatAuthIsPersonal,
  savedChatAuthOverridesAgyHost
} from '../chat/antigravity-chat-route'

const AGY_DIR_OPTIONS = [
  '--gemini-dir',
  '--gemini_dir',
  '-gemini-dir',
  '-gemini_dir',
  '--app-data-dir',
  '--app_data_dir',
  '-app-data-dir',
  '-app_data_dir'
] as const

type InstalledAgyModelEntry = { id: string; label: string }

function installedModelEntries(stdout: string): InstalledAgyModelEntry[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(stdout)
  } catch {
    parsed = undefined
  }
  const command =
    isPlainRecord(parsed) && isPlainRecord(parsed.command) ? parsed.command : undefined
  const data = command && isPlainRecord(command.data) ? command.data : undefined
  const listed = data?.models ?? (isPlainRecord(parsed) ? parsed.models : undefined)
  const models = Array.isArray(listed) ? listed : []
  const entries: InstalledAgyModelEntry[] = []
  const seen = new Set<string>()
  const add = (idValue: unknown, labelValue: unknown) => {
    if (typeof idValue !== 'string') {
      return
    }
    const id = idValue.trim()
    if (!id || id.length > 256 || /[\s\p{Cc}]/u.test(id) || seen.has(id)) {
      return
    }
    seen.add(id)
    entries.push({
      id,
      label: typeof labelValue === 'string' && labelValue.trim() ? labelValue.trim() : id
    })
  }
  for (const entry of models) {
    if (isPlainRecord(entry)) {
      add(entry.id, entry.label)
    }
  }
  if (entries.length > 0) {
    return entries
  }
  for (const rawLine of stdout.split(/\r?\n/)) {
    const columns = rawLine.split('\t')
    if (columns.length >= 2) {
      add(columns[0], columns.slice(1).join('\t'))
    }
  }
  return entries
}

export function parseAgyInstalledModels(stdout: string): AgentSessionModelOption[] {
  return installedModelEntries(stdout).map(({ id, label }) => ({
    id,
    label,
    isDefault: false,
    efforts: []
  }))
}

function agyCommandModelDiscovery(pinnedHome?: string): AcpCommandModelDiscovery {
  return {
    kind: 'command',
    args: ['--output-format', 'json', 'models'],
    parse: parseAgyInstalledModels,
    listingNamesConfiguredModel: false,
    createListingFolder: async (dataDirectory, input) => {
      const folder = await agyDiscoveryFolder(dataDirectory)
      try {
        const userHome = antigravityUserHome(input.env)
        const sourceHome = pinnedHome ?? join(userHome, '.gemini')
        const includeUserGatewayConfig =
          input.antigravityChatAuth === undefined
            ? undefined
            : pinnedHome !== undefined
              ? savedChatAuthIsPersonal(input.antigravityChatAuth)
              : !savedChatAuthOverridesAgyHost(input.antigravityChatAuth)
        await prepareAgyInstalledModelsHome(folder.path, sourceHome, {
          ...(includeUserGatewayConfig === undefined ? {} : { includeUserGatewayConfig }),
          env: resolveProviderChildEnv({ env: input.env }, process.env),
          userHome
        })
        return folder
      } catch (error) {
        await folder.remove()
        throw error
      }
    },
    envInListingFolder: (folder) => ({ HOME: folder, USERPROFILE: folder })
  }
}

/** Session-based model discovery for agy: lists in a disposable folder without touching chat history. */
export function agySessionModelDiscovery(pinnedHome?: string): AcpSessionModelDiscovery {
  return {
    kind: 'session',
    sessionFreeModelListing: agyCommandModelDiscovery(pinnedHome),
    listingNamesConfiguredModel: false,
    inPrivateFolder: true,
    listsOnDemand: true,
    createSessionFolder: agyDiscoveryFolder,
    argsInSessionFolder: async (folder, args, env, options) => {
      const kept = removeAgentArgOption('antigravity', args, AGY_DIR_OPTIONS, undefined, 'required')
      const includeUserGatewayConfig =
        options?.antigravityChatAuth === undefined
          ? undefined
          : pinnedHome !== undefined
            ? savedChatAuthIsPersonal(options.antigravityChatAuth)
            : !savedChatAuthOverridesAgyHost(options.antigravityChatAuth)
      const userHome = antigravityUserHome(env)
      const homeArgs = await agyDiscoveryHomeArgs(folder, pinnedHome ?? join(userHome, '.gemini'), {
        ...(includeUserGatewayConfig === undefined ? {} : { includeUserGatewayConfig }),
        env: resolveProviderChildEnv({ env }, process.env),
        userHome
      })
      kept.splice(agentArgTerminatorIndex('antigravity', kept), 0, ...homeArgs)
      return kept
    },
    listsCommandsInChatFolder: true
  }
}
