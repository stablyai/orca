// Hermes runs every chat's tools in one gateway per profile. Orca's plugin there hands each tool the
// environment Orca wrote for its session (Hermes' per-session env hook, 0.23.1+), read at each spawn.
import { randomBytes } from 'node:crypto'
import { access, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { withHooksJsonPathLock } from '../agent-hooks/installation/configuration/hooks-json-write-async'
import type {
  PrepareSharedToolProcessSessionEnv,
  PublishSharedToolProcessSessionEnv,
  SharedToolProcessSessionEnvGap
} from '../runtime/agent-session/environment/shared-tool-process-session-env'
import { resolveHermesActiveProfileHome } from './hermes-default-home'
import {
  ensureHermesGatewayPluginCurrent,
  readManagedPluginInit,
  HERMES_SESSION_ENV_MINIMUM
} from './hermes-gateway-plugin-currency'
import {
  getConfigEnablement,
  parseHermesConfig,
  enablePlugin,
  updateConfigContent
} from './hermes-config-yaml'
import {
  getConfigPath,
  getPluginDir,
  getPluginFilesState,
  readConfigFile,
  writeConfigFile,
  writePluginFiles
} from './hermes-home-filesystem'
import { inSessionFileTurn } from './hermes-session-file-queue'
import { SHARED_TOOL_PROCESS_BOT_FIELD } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { compareAppVersions } from '../../shared/app-lifecycle/identity/app-version'
import { AgentSessionAcquisitionRefusal } from '../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import { AgentCliInstallationError } from '../native-chat/agent-launch/agent-cli-installation-error'
import {
  HERMES_PLUGIN_NAME,
  HERMES_CHAT_PLUGIN_NAME,
  type HermesPlugin,
  HERMES_SESSION_ENV_DIR,
  HERMES_SESSION_ID_PATTERN
} from './hermes-managed-plugin-source'

const GATEWAY_OUTDATED = "Hermes' gateway runs an older Orca plugin and did not reload it"

export const publishHermesSessionToolEnv: PublishSharedToolProcessSessionEnv = async ({
  env,
  providerSessionId,
  values,
  live,
  mustReach,
  agentVersion
}) => {
  if (!new RegExp(`^${HERMES_SESSION_ID_PATTERN}$`).test(providerSessionId)) {
    throw new Error('Hermes named its session with characters Orca does not write to a file name')
  }
  const home = await chatProfileHome(env)
  // Without Orca's plugin loaded in this profile nothing reads the file; its tools keep no identity.
  const gateway = home && (await chatGateway(home, agentVersion))
  if (mustReach) {
    assertBotToolsCanBeReached(!!gateway, agentVersion)
  }
  if (!gateway || !home) {
    return async () => undefined
  }
  if (mustReach && gateway !== 'current') {
    throw new AgentSessionAcquisitionRefusal(`${GATEWAY_OUTDATED}.`, 'botToolsGatewayOutdated')
  }
  const dir = join(home, HERMES_SESSION_ENV_DIR)
  const file = join(dir, `${providerSessionId}.json`)
  const publication = Symbol(providerSessionId)
  await inSessionFileTurn(file, async () => {
    // A child that exited while this waited must not replace a reopened chat's file.
    if (!live()) {
      return
    }
    await mkdir(dir, { recursive: true, mode: 0o700 })
    await writeStaged(file, mustReach ? { ...values, [BOT_MARK]: '1' } : values)
    owners.set(file, publication)
  })
  return () =>
    inSessionFileTurn(file, async () => {
      // A later child of the same conversation owns the file now.
      if (owners.get(file) !== publication) {
        return
      }
      owners.delete(file)
      // A bot's shell that outlives its chat must still be refused, not run as the owner.
      await (mustReach ? writeStaged(file, { [BOT_MARK]: '1' }) : rm(file, { force: true }))
    })
}

/** What keeps a Hermes chat launched with `env` from running Orca commands as itself, or null. */
export const hermesSessionEnvGap: SharedToolProcessSessionEnvGap = async ({
  env,
  agentVersion,
  canPrepare
}) => {
  if (!hasSessionEnv(agentVersion)) {
    return `Hermes ${agentVersion} can't give each chat's tools their own environment (${HERMES_SESSION_ENV_MINIMUM} or newer can)`
  }
  const home = await chatProfileHome(env)
  const gateway = home && (await chatGateway(home, agentVersion))
  if (!gateway) {
    if (home && canPrepare) {
      try {
        if (await chatPluginPlan(home)) {
          return null
        }
      } catch {
        // An unreadable profile cannot supply Chat identity.
      }
    }
    return 'Orca cannot set up tools for this Hermes profile. Check its plugins and the Hermes setting in Settings → Agents'
  }
  return gateway === 'stale' ? GATEWAY_OUTDATED : null
}

async function chatGateway(home: string, version: string | undefined) {
  const selected = () => withHooksJsonPathLock(getConfigPath(home), () => enabledPlugin(home))
  const plugin = await selected()
  if (!plugin || !hasSessionEnv(version)) {
    return plugin ? 'stale' : null
  }
  // A terminal may replace orca-chat while the gateway replies. Never hold the config lock over IPC.
  const state = await ensureHermesGatewayPluginCurrent(home, plugin)
  if (state !== 'current') {
    const replacement = await selected()
    if (replacement && replacement !== plugin) {
      return ensureHermesGatewayPluginCurrent(home, replacement)
    }
  }
  return state
}

/** The launch pins HERMES_HOME; a chat on the root follows its active profile, as Hermes does. */
async function chatProfileHome(env: Readonly<Record<string, string>>): Promise<string | null> {
  const pinned = env.HERMES_HOME?.trim()
  return pinned ? resolveHermesActiveProfileHome(pinned) : null
}

/** An unread version counts, as its launch does. */
function hasSessionEnv(agentVersion: string | undefined): boolean {
  return !agentVersion || compareAppVersions(agentVersion, HERMES_SESSION_ENV_MINIMUM) >= 0
}

const BOT_MARK = SHARED_TOOL_PROCESS_BOT_FIELD

/** Renamed into place so a tool spawned meanwhile never reads half a file. */
async function writeStaged(file: string, values: Readonly<Record<string, string | null>>) {
  const staged = `${file}.${randomBytes(6).toString('hex')}.tmp`
  await writeFile(staged, JSON.stringify(values), { mode: 0o600 })
  await rename(staged, file)
}

/** A bot's tools carry its limits only through Orca's plugin, on a Hermes with per-session env,
 *  in a gateway that loaded this build's plugin (reloaded in place when it predates it). */
function assertBotToolsCanBeReached(installed: boolean, version: string | undefined): void {
  if (!installed) {
    throw new AgentSessionAcquisitionRefusal(
      'Enable agent status hooks for Hermes and check the bot’s profile allows Orca’s plugin.',
      'botToolsNeedStatusHooks'
    )
  }
  if (version && !hasSessionEnv(version)) {
    throw AgentCliInstallationError.tooOld('hermes', {
      version,
      minimumVersion: HERMES_SESSION_ENV_MINIMUM
    })
  }
}

async function enabledPlugin(home: string): Promise<HermesPlugin | null> {
  const config = await readFile(join(home, 'config.yaml'), 'utf-8').catch(() => null)
  const parsed = parseHermesConfig(config)
  if (!parsed.ok) {
    return null
  }
  for (const plugin of [HERMES_PLUGIN_NAME, HERMES_CHAT_PLUGIN_NAME] as const) {
    const { enabled, disabled } = getConfigEnablement(parsed.config, plugin)
    if (!enabled || disabled) {
      continue
    }
    if (plugin === HERMES_CHAT_PLUGIN_NAME) {
      return (await readManagedPluginInit(home, plugin)) ? plugin : null
    }
    if (
      await access(join(getPluginDir(home, plugin), '__init__.py')).then(
        () => true,
        () => false
      )
    ) {
      return plugin
    }
  }
  return null
}

// Never replace a user plugin, override a disable or repair terminal status from Chat.
async function chatPluginPlan(home: string) {
  const configPath = getConfigPath(home)
  const parsed = await readConfigFile(configPath)
  if (!parsed.ok) {
    return null
  }
  const status = getConfigEnablement(parsed.config)
  const chat = getConfigEnablement(parsed.config, HERMES_CHAT_PLUGIN_NAME)
  if (
    (parsed.config.plugins != null && status.detail !== null) ||
    status.enabled ||
    status.disabled ||
    chat.disabled ||
    (await getPluginFilesState(getPluginDir(home))).present
  ) {
    return null
  }
  const dir = getPluginDir(home, HERMES_CHAT_PLUGIN_NAME)
  const files = await getPluginFilesState(dir)
  if (files.unmanaged || files.error || (files.managed && !chat.enabled)) {
    return null
  }
  const next = updateConfigContent(parsed.content, (config) =>
    enablePlugin(config, HERMES_CHAT_PLUGIN_NAME)
  )
  return next.content === null
    ? null
    : { dir, configPath, before: parsed.content, after: next.content }
}

export const prepareHermesChatTools: PrepareSharedToolProcessSessionEnv = async ({
  env,
  agentVersion,
  canPrepare
}) => {
  if (!hasSessionEnv(agentVersion ?? undefined) || !canPrepare()) {
    return
  }
  try {
    const home = await chatProfileHome(env)
    if (!home || (await enabledPlugin(home)) || !canPrepare()) {
      return
    }
    await withHooksJsonPathLock(getConfigPath(home), async () => {
      const plan = await chatPluginPlan(home)
      if (!plan || !canPrepare()) {
        return
      }
      const created = new Map<string, string>()
      let saved = false
      try {
        await writePluginFiles(plan.dir, HERMES_CHAT_PLUGIN_NAME, created)
        if (canPrepare()) {
          await writeConfigFile(plan.configPath, plan.before, plan.after)
          saved = true
        }
      } finally {
        // An unregistered pair looks like a deliberate opt-out on the next launch.
        if (!saved && created.size && (await enabledPlugin(home)) !== HERMES_CHAT_PLUGIN_NAME) {
          for (const [file, content] of created) {
            if ((await readFile(file, 'utf8').catch(() => null)) === content) {
              await rm(file, { force: true })
            }
          }
        }
      }
    })
  } catch (error) {
    // A bot still requires the running gateway's proof before any of its tools can run.
    console.warn('[hermes] could not prepare chat tools:', error)
  }
}

/** Each file's latest publication; files are written and removed only in this process. */
const owners = new Map<string, symbol>()
