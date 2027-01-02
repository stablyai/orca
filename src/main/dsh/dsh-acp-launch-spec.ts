import type { BigIntStats } from 'node:fs'
import { access, lstat, mkdir, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { DSH_ACP_DIALECT } from '../acp/acp-dialects/dsh-dialect'
import { directoryAccountBinding } from '../acp/launch/acp-account-binding'
import { isValidEnvironmentVariableName } from '#shared/shell/launch/environment-overlay'
import type { AcpInstructionsDelivery } from '../acp/launch/acp-instructions'
import { agentSessionSetupFor } from '#shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import { ACP_CHAT_COMMAND_IGNORING_TERMINAL } from '#shared/agent-launch/catalog/acp-chat-command-display'
import {
  resumeInvocationFromOptions,
  type StructuredAgentSessionHistory
} from '../native-chat/conversation-adoption/structured-agent-cli-conversations'
import { DSH_TRANSCRIPT_IMPORT } from './dsh-transcript-import'
import { readDshConfiguredModel, resolveDshHomeForEnv } from './dsh-configured-model'
import { dshDesktopProviderArgs } from './dsh-desktop-provider-patch'
import { dshInstallDirectories } from './dsh-install-directories'

// Chats and terminals share DSH's session store under `$DSH_HOME/sessions`; `--resume` reopens by id.
const DSH_SESSION_HISTORY: StructuredAgentSessionHistory = {
  rowAgents: ['dsh'],
  rowSessionId: (link) => link.handle.nativeId,
  parseResumeArgs: (args) =>
    resumeInvocationFromOptions(args, {
      targetless: [],
      markers: ['-r', '--resume']
    })
}

// DSH listens on ACP before its providers finish loading. Waiting in apply would block appReady.
const DSH_MODEL_STARTUP = `function waitForModels(ctx, markReady) {
  const appReady = ctx.get('appReady', false)
  if (appReady || markReady) {
    const ready = new Promise(resolve => {
      if (!appReady) return resolve(true)
      // An unrelated plugin can stall startup indefinitely.
      const timer = setTimeout(resolve, 5000).unref()
      appReady.onReady(() => {
        clearTimeout(timer)
        resolve(true)
      })
    }).then(loaded => loaded && markReady?.())
    const stopWaiting = ctx.on('agent/created', ({ signal }) => {
      if (signal?.aborted) return
      return new Promise(resolve => {
        const finish = () => {
          signal?.removeEventListener('abort', finish)
          resolve()
        }
        signal?.addEventListener('abort', finish, { once: true })
        ready.then(finish)
      })
    })
    ready.then(stopWaiting)
  }
}`

// Rewriting and restoring the same bytes during launch leaves the catalog's content stamp unchanged.
async function dshProjectRevision(directory: string): Promise<string | null | undefined> {
  const revision = (file: BigIntStats) =>
    [file.dev, file.ino, file.size, file.ctimeNs, file.mtimeNs].join(':')
  const path = join(directory, '.env')
  try {
    const file = await lstat(path, { bigint: true })
    return file.isSymbolicLink()
      ? `${revision(file)}:${revision(await stat(path, { bigint: true }))}`
      : revision(file)
  } catch (error) {
    // DSH ignores inaccessible files. Keep that case distinct from a missing file.
    return isDefinitiveAbsence(error) ? undefined : null
  }
}

async function prepareDshListing(directory: string) {
  const revision = await dshProjectRevision(directory)
  return {
    // A listing with no project settings can start in its private folder, away from other probes.
    launchInSessionFolder: !revision,
    async confirm(folder: string) {
      if ((await dshProjectRevision(directory)) !== revision) {
        throw new Error('DSH project settings changed during model discovery')
      }
      return access(join(folder, 'models-ready')).then(
        () => true,
        () => false
      )
    }
  }
}

async function dshListingStartup(folder: string) {
  const path = join(folder, 'orca-models.mjs')
  const plugin = `import { writeFile } from 'node:fs/promises'
${DSH_MODEL_STARTUP}
export function apply(ctx) {
  waitForModels(ctx, () => writeFile(${JSON.stringify(join(folder, 'models-ready'))}, '').catch(() => {}))
  ctx.provide('orcaModels', {})
}
`
  await writeFile(path, plugin, { mode: 0o600 })
  return [
    { insert: [{ id: 'orca-models', name: path }] },
    { id: 'acp', inject: ['acpAppStartup', 'orcaModels'] }
  ]
}

/** Keeps a listing or tool-free session's files in its own Orca run folder, out of user history. */
async function dshSessionFolderArgs(
  folder: string,
  args: string[],
  purpose: 'listing' | 'tool-free'
): Promise<string[]> {
  const sessionsRoot = join(folder, 'sessions')
  await mkdir(sessionsRoot, { recursive: true, mode: 0o700 })
  const patchPath = join(folder, 'session-persistence.patch.json')
  const patch = JSON.stringify([
    { id: 'session-persistence-jsonl', config: { root: sessionsRoot } },
    { id: 'session-query-sqlite', disabled: true },
    ...(purpose === 'listing' ? await dshListingStartup(folder) : [])
  ])
  await writeFile(patchPath, patch, { mode: 0o600 })
  return [...args, '--patch', patchPath]
}

// DSH's ACP server forwards prompt text to the model without slash-command dispatch, so the same
// per-launch patch carries a plugin that runs DSH's own `/compact` command while the agent is idle.
const DSH_COMPACTION_PLUGIN = `// Route ACP /compact prompts to DSH's own command-compact service.
const COMPACT_COMMAND = '/compact'
const SEPARATORS = ' \\t\\r\\n'
const pending = new Map()
const discarded = new Set()

function messageText(message) {
  if (!message || !Array.isArray(message.content)) return ''
  let text = ''
  for (const block of message.content) {
    if (block && block.type === 'text' && typeof block.text === 'string') text += block.text
  }
  return text
}

function compactCommandLine(agent, message) {
  if (!agent || !message || typeof message.id !== 'string') return null
  if (agent.session?.header?.origin === 'subagent') return null
  if (message.source?.kind !== 'user') return null
  const line = messageText(message).trim()
  const lower = line.toLowerCase()
  if (!lower.startsWith(COMPACT_COMMAND)) return null
  const next = lower[COMPACT_COMMAND.length]
  if (next !== undefined && !SEPARATORS.includes(next)) return null
  return COMPACT_COMMAND + line.slice(COMPACT_COMMAND.length)
}

export function apply(ctx) {
  ctx.on('agent/inbox/inserted', ({ agent, message } = {}) => {
    if (message && discarded.has(message.id)) {
      discarded.delete(message.id)
      if (typeof agent?.inbox?.remove === 'function') {
        try { agent.inbox.remove(message.id) } catch {}
      }
      return
    }
    if (!agent || !message || pending.has(message.id)) return
    const line = compactCommandLine(agent, message)
    if (line === null) return
    const commands = ctx.get?.('commands')
    if (!commands || typeof commands.execute !== 'function') return
    if (typeof commands.find === 'function' && !commands.find(agent, 'compact')) return
    let outcome
    try {
      outcome = Promise.resolve(commands.execute(agent, line, [], new AbortController().signal)).then(
        (execution) => ({ execution }),
        (error) => ({ error })
      )
    } catch (error) {
      outcome = Promise.resolve({ error })
    }
    pending.set(message.id, outcome)
  })

  ctx.on('agent/inbox/discarded', ({ message } = {}) => {
    if (message && typeof message.id === 'string') pending.delete(message.id)
  })

  ctx.on('agent/pre-step', (payload, next) => {
    const { messages } = payload || {}
    if (!Array.isArray(messages)) return next()
    const intercepted = messages.filter((message) => pending.has(message.id))
    if (intercepted.length === 0) return next()
    const ids = new Set(intercepted.map((message) => message.id))
    return Promise.all(intercepted.map((message) => pending.get(message.id))).then((outcomes) => {
      for (const id of ids) pending.delete(id)
      for (const outcome of outcomes) {
        let error
        if (outcome.error) {
          error = outcome.error
        } else if (!outcome.execution) {
          error = new Error('DSH did not accept /compact')
        } else if (!outcome.execution.result) {
          error = new Error('DeepSeek Harness does not support /compact')
        } else if (outcome.execution.result.kind === 'error') {
          error = new Error(outcome.execution.result.text || 'Compaction failed')
        }
        if (error) {
          // DSH returns a claimed message to the inbox when its turn fails; drop
          // this command so the next wake cannot replay it or compact twice.
          for (const id of ids) discarded.add(id)
          throw error
        }
      }
      if (ids.size === messages.length) return { kind: 'enter', messages: [] }
      return next().then((decision) => {
        if (decision.kind !== 'enter') return decision
        const remaining = decision.messages.filter((message) => !ids.has(message.id))
        return { ...decision, messages: remaining }
      })
    })
  })
}
`

// DSH mounts standing instructions via a per-launch Cordis `--patch` plugin without modifying
// workspace files; `interpolate: false` keeps `{{...}}` text literal (checked live on 0.2.2-rc.5).
const deliverDshInstructions: AcpInstructionsDelivery = {
  eachStart: true,
  withoutText: true,
  launch: async ({ text, emptyFolder, fullAccess, env }) => {
    const dir = await emptyFolder()
    const release = () => rm(dir, { recursive: true, force: true }).catch(() => undefined)
    try {
      const pluginPath = join(dir, 'orca-instructions.mjs')
      const compactionPluginPath = join(dir, 'orca-compaction.mjs')
      const patchPath = join(dir, 'orca-instructions.patch.json')
      const sandboxKeptPath = join(dir, 'sandbox-kept')
      // Presets persist across downgrade. Keep grants process-local and revoke old elevated overrides.
      const plugin = `import { writeFileSync } from 'node:fs'
${DSH_MODEL_STARTUP}
export const inject = ['systemPrompt', 'sandboxPolicy', 'approval']
export function apply(ctx) {
  waitForModels(ctx)
  const text = ${JSON.stringify(text)}
  if (text) ctx.systemPrompt.section({ name: 'orca-instructions', order: 900, text, interpolate: false })
  const full = ${fullAccess === true}
  ctx.on('agent/created', ({ agent: { session } }) => {
    const child = session.header.origin === 'subagent'
    const unsandboxed = () => ctx.sandboxPolicy.resolve({ session }).mode === 'danger-full-access'
    const approval = () => ctx.approval.overrideOf(session) ?? ctx.approval.config.policy ?? 'ask'
    if (full) {
      // A saved stricter sandbox stays: a grant written to the log would outlive Full access.
      if (child || unsandboxed()) return
      // DSH's 'never' rejects every request to leave the sandbox.
      if (approval() === 'never') {
        session.append('approval/policy', { policy: 'ask' })
      }
      if (ctx.sandboxPolicy.overrideOf(session) !== undefined) {
        try {
          writeFileSync(${JSON.stringify(sandboxKeptPath)}, '')
        } catch {
          // A failed notice must not turn a valid resume into a replacement chat.
        }
      }
      return
    }
    if (unsandboxed()) {
      session.append('sandbox/mode', { mode: 'workspace-write' })
    }
    if (!child && approval() === 'never') {
      session.append('approval/policy', { policy: 'ask' })
    }
    if (unsandboxed() || (!child && approval() !== 'ask')) {
      throw new Error('DSH cannot apply this permission to the saved session. Start a new chat.')
    }
  })
  // Other entries may wait for the disabled entry's service. This one only reports and never switches.
  if (!ctx.get('permissionPresets', false)) {
    const names = ['read-only', 'workspace-write', 'danger-full-access']
    const sandbox = (session) => ctx.sandboxPolicy.resolve({ session }).mode
    const refuseSwitch = (session, name) => {
      if (name !== sandbox(session)) throw new Error('Orca sets the permission of this chat. Change it in Orca.')
    }
    ctx.provide('permissionPresets', {
      names,
      defaultPreset: full ? 'danger-full-access' : 'workspace-write',
      resolve: (name) => {
        if (!names.includes(name)) throw new Error('Unknown DSH permission preset: ' + name)
        return { sandbox: name, approval: name === 'danger-full-access' ? 'never' : 'ask' }
      },
      // DSH saves a reported 'danger-full-access' into each subagent's log; 'custom' is its no-match value.
      current: (session) => (sandbox(session) === 'danger-full-access' ? 'custom' : sandbox(session)),
      set: refuseSwitch,
      apply: refuseSwitch
    })
  }
  ctx.provide('orcaPermissions', {})
}
`
      const patch = JSON.stringify([
        { id: 'permission', disabled: true },
        {
          insert: [
            { id: 'orca-instructions', name: pluginPath },
            { id: 'orca-compaction', name: compactionPluginPath }
          ]
        },
        { id: 'acp', inject: ['acpAppStartup', 'orcaPermissions'] }
      ])
      await writeFile(pluginPath, plugin, { mode: 0o600 })
      await writeFile(compactionPluginPath, DSH_COMPACTION_PLUGIN, { mode: 0o600 })
      await writeFile(patchPath, patch, { mode: 0o600 })
      return {
        args: [...(await dshDesktopProviderArgs(dir, env)), '--patch', patchPath],
        reopenNotice: () =>
          access(sandboxKeptPath).then(
            () => 'dsh-sandbox-kept' as const,
            () => null
          ),
        release
      }
    } catch (error: unknown) {
      await release()
      throw error
    }
  }
}

const DSH_PERMISSION_MODE_ENV = 'DSH_PERMISSION_MODE'

// DSH reads this for its sandbox and approval policy; Chat permissions come from Orca.
export function scrubDshAcpEnvironment(
  env: Record<string, string>,
  inherited: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform
): string[] {
  const isPermissionKey = (key: string): boolean =>
    platform === 'win32'
      ? key.toUpperCase() === DSH_PERMISSION_MODE_ENV
      : key === DSH_PERMISSION_MODE_ENV
  const removed = new Set<string>([DSH_PERMISSION_MODE_ENV])
  for (const key of Object.keys(env)) {
    const invalid = !isValidEnvironmentVariableName(key)
    if (invalid || isPermissionKey(key)) {
      delete env[key]
      if (!invalid) {
        removed.add(key)
      }
    }
  }
  for (const key of Object.keys(inherited)) {
    if (isPermissionKey(key)) {
      removed.add(key)
    }
  }
  return [...removed]
}

export const DSH_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'dsh',
  command: ACP_CHAT_COMMAND_IGNORING_TERMINAL.dsh.command,
  // The terminal agent's Command setting runs `dsh-tui`, not the official `dsh` ACP server.
  ignoreAgentCommandSetting: true,
  args: () => [...ACP_CHAT_COMMAND_IGNORING_TERMINAL.dsh.args],
  env: {},
  fullAccessEnv: { [DSH_PERMISSION_MODE_ENV]: 'danger-full-access' },
  scrubEnvironment: (env, inherited) => scrubDshAcpEnvironment(env, inherited),
  dialect: DSH_ACP_DIALECT,
  loginCommand: agentSessionSetupFor('dsh')?.loginCommand ?? [],
  account: directoryAccountBinding('DSH_HOME', (homePath) => join(homePath, '.dsh')),
  installDirectories: dshInstallDirectories,
  minimumVersions: ['0.2.0'],
  // Other tools install a `dsh` too (FreeSurfer's exits 1 on any flag); by name alone it would be DSH.
  refusedVersionIsAnotherProgram: true,
  configuredModel: (env) => readDshConfiguredModel(env),
  modelDiscovery: {
    kind: 'session',
    listingNamesConfiguredModel: false,
    inPrivateFolder: true,
    prepareChatFolderListing: prepareDshListing,
    listsOnDemand: true,
    argsInSessionFolder: async (folder, args, env) => [
      ...(await dshSessionFolderArgs(folder, args, 'listing')),
      ...(await dshDesktopProviderArgs(folder, env))
    ]
  },
  modelConfigFiles: ({ env, homePath, directory }) => {
    const dshHome = resolveDshHomeForEnv(env, homePath)
    return [
      join(directory, '.env'),
      join(dshHome, '.env'),
      join(dshHome, 'cordis.patch.yml'),
      join(dshHome, '.credentials.yaml'),
      join(dshHome, 'settings.yml'),
      join(dshHome, 'settings.yaml'),
      join(dshHome, 'storages', 'settings.json'),
      join(dshHome, 'profiles', 'acp', 'cordis.patch.yml'),
      join(dshHome, 'profiles', 'acp', 'package.json'),
      join(dshHome, 'profiles', 'desktop', 'cordis.patch.yml')
    ]
  },
  instructions: deliverDshInstructions,
  // DSH ships /compact, but its ACP server does not dispatch slash commands; the per-launch plugin
  // above routes /compact to DSH's command-compact service.
  compaction: true,
  absoluteMcpCommands: true,
  transcriptImport: DSH_TRANSCRIPT_IMPORT,
  sessionHistory: DSH_SESSION_HISTORY,
  // DSH ACP implements session/resume without transcript replay and has no session/delete.
  resumePreference: 'resume',
  keepsEverySession: true,
  toolFreeSessionStoreArgs: (folder) => dshSessionFolderArgs(folder, [], 'tool-free')
}
