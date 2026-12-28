// Whether the Hermes gateway that runs a profile's tools has loaded this build's Orca plugin. The
// plugin marks each process it loads in (`.loaded-<pid>`, holding its generation); the gateway's
// control socket reloads plugins in place, so a gateway that predates an update needs no restart.
import { createHash } from 'node:crypto'
import { readdir, readFile, realpath, rm, stat } from 'node:fs/promises'
import { connect } from 'node:net'
import { basename, dirname, join, resolve } from 'node:path'
import { compareAppVersions } from '#shared/app-lifecycle/identity/app-version'
import { SHARED_TOOL_PROCESS_BOT_FIELD } from '#shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { durableWriteTempPath, writeFileDurableIfCurrent } from '../filesystem/durable-file-write'
import { withHooksJsonPathLock } from '../agent-hooks/installation/configuration/hooks-json-write-async'
import { getConfigEnablement } from './hermes-config-yaml'
import { getConfigPath, getPluginDir, readConfigFile } from './hermes-home-filesystem'
import { inSessionFileTurn } from './hermes-session-file-queue'
import {
  getPluginInitSource,
  getPluginManifest,
  hermesPluginGeneration,
  type HermesPlugin,
  HERMES_PLUGIN_LOADED_PREFIX,
  HERMES_PLUGIN_MARKER,
  HERMES_PLUGIN_NAME,
  HERMES_SESSION_ENV_DIR
} from './hermes-managed-plugin-source'

const RELOAD_TIMEOUT_MS = 15_000
const IDENTIFY_TIMEOUT_MS = 2_000
/** The first Hermes that gives each session's tools their own environment. */
export const HERMES_SESSION_ENV_MINIMUM = '0.23.1'
const MAX_RESPONSE_BYTES = 512 * 1024

export type HermesGatewayPluginState = 'current' | 'noGateway' | 'stale'

const checks = new Map<string, Promise<HermesGatewayPluginState>>()
/** Each profile's gateway already sent a reload of this build's plugin this run: one that still
 *  can't mark itself (a clashing plugin) isn't reloaded again, since every reload briefly drops
 *  every session's env. Hermes reloads one profile per request, so the key names both. */
const reloaded = new Set<string>()

/** Reloads the serving gateway's plugins, once per gateway, when it runs an older plugin than this
 *  build's. Concurrent checks of one home share an answer. */
export function ensureHermesGatewayPluginCurrent(
  home: string,
  plugin: HermesPlugin = HERMES_PLUGIN_NAME
): Promise<HermesGatewayPluginState> {
  const key = `${home}\0${plugin}`
  const pending = checks.get(key)
  if (pending) {
    return pending
  }
  const check = checkGateway(home, plugin).finally(() => checks.delete(key))
  checks.set(key, check)
  return check
}

async function checkGateway(home: string, plugin: HermesPlugin): Promise<HermesGatewayPluginState> {
  const gateway = await servingGateway(home)
  if (!gateway) {
    return 'noGateway'
  }
  // Why: under host isolation the profile's plugin loads in a child, whose mark names the gateway it serves.
  if (await runsCurrentPlugin(home, gateway.pid, plugin)) {
    return 'current'
  }
  const key = `${home}\0${gateway.pid}\0${plugin}`
  if (reloaded.has(key)) {
    return 'stale'
  }
  // A gateway running a Hermes without per-session env can't mark itself however often it reloads.
  const running = (await queryGateway(gateway.home, 'identify', {}, IDENTIFY_TIMEOUT_MS))
    ?.code_version
  if (typeof running === 'string' && compareAppVersions(running, HERMES_SESSION_ENV_MINIMUM) < 0) {
    return 'stale'
  }
  // Check ownership after identify. A terminal can replace the Chat plugin while the gateway replies.
  if (!(await pluginFilesCurrent(home, plugin))) {
    return 'stale'
  }
  // Spent only once the gateway answered: a socket that refused can be tried again later.
  if (await reloadGatewayPlugins(home)) {
    reloaded.add(key)
  }
  return (await runsCurrentPlugin(home, gateway.pid, plugin)) ? 'current' : 'stale'
}

/** The profile's own gateway, else the root's when it serves its profiles from there: by its pid
 *  record, or (a service may unlink that) its control socket's answer. */
async function servingGateway(home: string): Promise<{ home: string; pid: number } | null> {
  const root = rootOfProfile(home)
  for (const candidate of root ? [home, root] : [home]) {
    const record = await readFile(join(candidate, 'gateway.pid'), 'utf-8').catch(() => null)
    const recorded = record ? parsePid(record) : null
    if (recorded !== null && isAlive(recorded)) {
      return { home: candidate, pid: recorded }
    }
    const pid = (await queryGateway(candidate, 'identify', {}, IDENTIFY_TIMEOUT_MS))?.pid
    if (typeof pid === 'number' && Number.isInteger(pid) && pid > 0) {
      return { home: candidate, pid }
    }
  }
  return null
}

function rootOfProfile(home: string): string | null {
  return basename(dirname(home)) === 'profiles' ? dirname(dirname(home)) : null
}

/** Hermes' JSON record, or the bare number older ones wrote. */
function parsePid(record: string): number | null {
  try {
    const parsed: unknown = JSON.parse(record)
    const pid: unknown =
      typeof parsed === 'object' && parsed !== null && 'pid' in parsed ? parsed.pid : parsed
    return typeof pid === 'number' && Number.isInteger(pid) && pid > 0 ? pid : null
  } catch {
    return null
  }
}

function isAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false
  }
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // Alive, but another user's.
    return error instanceof Error && 'code' in error && error.code === 'EPERM'
  }
}

const POSITIVE_PID = /^[1-9]\d*$/

function parsePositivePid(raw: string | undefined): number | null {
  if (!raw || !POSITIVE_PID.test(raw)) {
    return null
  }
  const pid = Number(raw)
  return Number.isSafeInteger(pid) && pid > 0 ? pid : null
}

/** `.loaded-<pid>` is written by the gateway itself; `.loaded-<servedPid>-<writerPid>` is written
 *  by a `plugin_host_child` serving `servedPid`. */
function parseLoadedMarkIds(suffix: string): { servedPid: number; writerPid: number } | null {
  const parts = suffix.split('-')
  if (parts.length === 1) {
    const pid = parsePositivePid(parts[0])
    return pid === null ? null : { servedPid: pid, writerPid: pid }
  }
  if (parts.length === 2) {
    const servedPid = parsePositivePid(parts[0])
    const writerPid = parsePositivePid(parts[1])
    return servedPid === null || writerPid === null ? null : { servedPid, writerPid }
  }
  return null
}

/** Also drops the marks of processes that ended and old closed-bot marks, so they don't pile up. */
async function runsCurrentPlugin(
  home: string,
  gatewayPid: number,
  plugin: HermesPlugin
): Promise<boolean> {
  const dir = join(home, HERMES_SESSION_ENV_DIR)
  const names = await readdir(dir).catch((): string[] => [])
  let current = false
  for (const name of names) {
    if (!name.startsWith(HERMES_PLUGIN_LOADED_PREFIX)) {
      await dropOldClosedBotMark(join(dir, name))
      continue
    }
    const ids = parseLoadedMarkIds(name.slice(HERMES_PLUGIN_LOADED_PREFIX.length))
    if (ids === null || !isAlive(ids.writerPid)) {
      await rm(join(dir, name), { force: true }).catch(() => undefined)
      continue
    }
    // Why: only the gateway, or a host child serving it, runs its chats; skip unrelated live marks without reading them.
    if (current || ids.servedPid !== gatewayPid) {
      continue
    }
    const generation = await readFile(join(dir, name), 'utf-8').catch(() => null)
    if (generation?.trim() === hermesPluginGeneration(plugin)) {
      current = true
    }
  }
  return current
}

const CLOSED_BOT_MARK_DAYS = 7

/** A closed bot chat's token-free mark refuses a shell that outlived it; after a week none is left. */
async function dropOldClosedBotMark(file: string): Promise<void> {
  if (!file.endsWith('.json')) {
    return
  }
  const old = async () => {
    const info = await stat(file).catch(() => null)
    return info !== null && Date.now() - info.mtimeMs >= CLOSED_BOT_MARK_DAYS * 86_400_000
  }
  if (!(await old())) {
    return
  }
  // Checked again in the file's turn: a reopened chat may be publishing over it.
  await inSessionFileTurn(file, async () => {
    const text = await readFile(file, 'utf-8').catch(() => null)
    if (text === JSON.stringify({ [SHARED_TOOL_PROCESS_BOT_FIELD]: '1' }) && (await old())) {
      await rm(file, { force: true }).catch(() => undefined)
    }
  })
}

export async function readManagedPluginInit(
  home: string,
  plugin: HermesPlugin
): Promise<string | null> {
  const dir = getPluginDir(home, plugin)
  const [manifest, init] = await Promise.all(
    ['plugin.yaml', '__init__.py'].map((name) =>
      readFile(join(dir, name), 'utf-8').catch(() => null)
    )
  )
  // Orca owns the plugin only when both files say so (as getPluginFilesState decides).
  return manifest?.includes(HERMES_PLUGIN_MARKER) && init?.includes(HERMES_PLUGIN_MARKER)
    ? init
    : null
}

async function pluginFilesCurrent(home: string, plugin: HermesPlugin): Promise<boolean> {
  const configPath = getConfigPath(home)
  const enabled = async () => {
    const config = await readConfigFile(configPath)
    const state = config.ok && getConfigEnablement(config.config, plugin)
    return state && state.enabled && !state.disabled
  }
  // Serialize file refresh with replacement and opt-out, keeping gateway IPC outside the lock.
  return withHooksJsonPathLock(configPath, async () => {
    const init = await readManagedPluginInit(home, plugin)
    if (!init || !(await enabled())) {
      return false
    }
    if (init.includes(hermesPluginGeneration(plugin))) {
      return true
    }
    const dir = getPluginDir(home, plugin)
    for (const [name, contents] of [
      ['plugin.yaml', getPluginManifest(plugin)],
      ['__init__.py', getPluginInitSource(plugin)]
    ] as const) {
      const filePath = join(dir, name)
      const before = await readFile(filePath, 'utf8').catch(() => null)
      if (!before?.includes(HERMES_PLUGIN_MARKER)) {
        return false
      }
      const saved = await writeFileDurableIfCurrent(
        durableWriteTempPath(filePath, 'hermes-plugin'),
        filePath,
        contents,
        async () =>
          (await enabled()) && (await readFile(filePath, 'utf8').catch(() => null)) === before,
        (await stat(filePath)).mode & 0o777
      )
      if (!saved) {
        return false
      }
    }
    return true
  })
}

/** Hermes' own route: the profile's gateway, else the root gateway serving that profile. */
async function reloadGatewayPlugins(home: string): Promise<boolean> {
  const root = rootOfProfile(home)
  const answered = await queryGateway(home, 'reload-plugins', { home })
  if (answered || !root) {
    return answered !== null
  }
  return (await queryGateway(root, 'reload-plugins', { home })) !== null
}

/** One JSON line in, one out (Hermes' control-socket contract); null when nothing answers. */
async function queryGateway(
  home: string,
  verb: string,
  params: Record<string, string>,
  timeoutMs = RELOAD_TIMEOUT_MS
): Promise<Record<string, unknown> | null> {
  const path = await controlSocketPath(home)
  if (!path) {
    return null
  }
  return new Promise((done) => {
    const socket = connect(path)
    let received = ''
    const finish = (result: Record<string, unknown> | null) => {
      clearTimeout(timer)
      socket.destroy()
      done(result)
    }
    const timer = setTimeout(() => finish(null), timeoutMs)
    socket.setEncoding('utf-8')
    socket.on('connect', () => {
      socket.write(
        `${JSON.stringify({ verb, id: 1, protocol: 1, ...(Object.keys(params).length > 0 ? { params } : {}) })}\n`
      )
    })
    socket.on('data', (chunk: string) => {
      received += chunk
      const end = received.indexOf('\n')
      if (end !== -1 || received.length > MAX_RESPONSE_BYTES) {
        finish(parseAnswer(end === -1 ? '' : received.slice(0, end)))
      }
    })
    socket.on('end', () => finish(parseAnswer(received)))
    socket.on('error', () => finish(null))
  })
}

function parseAnswer(line: string): Record<string, unknown> | null {
  try {
    const answer: unknown = JSON.parse(line)
    if (typeof answer !== 'object' || answer === null || !('ok' in answer) || answer.ok !== true) {
      return null
    }
    const result = 'result' in answer ? answer.result : null
    return typeof result === 'object' && result !== null ? { ...result } : null
  } catch {
    return null
  }
}

/** POSIX: `<home>/gateway.sock`, or the path its pointer file names; Windows: a per-home pipe. */
async function controlSocketPath(home: string): Promise<string | null> {
  if (process.platform === 'win32') {
    // Hermes hashes os.path.normcase(Path(home).resolve()): lower case, backslashes.
    const resolved = (await realpath(home).catch(() => resolve(home))).toLowerCase()
    const hash = createHash('sha256').update(resolved).digest('hex').slice(0, 16)
    return `\\\\.\\pipe\\hermes-gateway-${hash}`
  }
  const direct = join(home, 'gateway.sock')
  if (
    await readdir(home)
      .then((names) => names.includes('gateway.sock'))
      .catch(() => false)
  ) {
    return direct
  }
  const pointer = await readFile(join(home, 'gateway.sock.path'), 'utf-8').catch(() => '')
  // Hermes writes it with Python's utf-8-sig, which may lead with a byte-order mark.
  return (pointer.charCodeAt(0) === 0xfeff ? pointer.slice(1) : pointer).trim() || null
}
