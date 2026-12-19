import { homedir } from 'node:os'
import { basename, resolve } from 'node:path'
import {
  createProjectSwitcher,
  findHubRoot,
  HubConfigError,
  isFixtureMode
} from './quibo-core.mjs'
import { MissingDsnError, openReader } from './reader.mjs'

const STORAGE_KEY = 'activeProject'
// Room for a stdio MCP server to start; a shorter deadline reports it offline.
const PROBE_TIMEOUT_MS = 3000

function safeMessage(error) {
  // Only hub config errors are known not to quote file content.
  return error instanceof HubConfigError ? error.message : 'Cannot open this project'
}

// No hub is discovered or opened, so no database or MCP server can be reached.
function createFixtureProjects(orca) {
  const health = async () => ({ project: null, components: [], error: null })
  orca.panels.handle('projects', async () => ({ projects: [], active: '', error: null }))
  orca.panels.handle('switchProject', async () => ({ error: 'Fixture mode has no projects' }))
  orca.panels.handle('health', health)
  return { session: async () => null, selected: async () => '', health }
}

/** @param {import('orca/worker').OrcaWorker} orca */
export function createProjects(orca) {
  if (isFixtureMode()) {
    return createFixtureProjects(orca)
  }
  const switcher = createProjectSwitcher()
  let queue = Promise.resolve()

  // One at a time, so a slow resolve never undoes a newer switch.
  function serialize(task) {
    const run = queue.then(task)
    queue = run.catch(() => undefined)
    return run
  }

  async function setting(key) {
    return String((await orca.settings.get(key)) ?? '').trim()
  }

  async function known() {
    const listed = (await setting('projects'))
      .split(';')
      .map((entry) => entry.trim())
      .filter(Boolean)
      .map((entry) => resolve(homedir(), entry.replace(/^~(?=$|[\\/])/, homedir())))
    let discovered
    let error = null
    try {
      // The worker's own cwd says nothing about the user's project.
      discovered = findHubRoot({ cwd: homedir() })
    } catch (cause) {
      error = safeMessage(cause)
    }
    const roots = [...new Set(discovered ? [...listed, discovered] : listed)]
    return { roots, discovered, error }
  }

  /** Empty string means the plugin's own database settings. */
  async function selected() {
    const stored = await orca.storage.get(STORAGE_KEY)
    if (typeof stored === 'string') {
      return stored
    }
    // Never chosen: an explicit env file outranks a discovered hub.
    return (await setting('envFile')) ? '' : ((await known()).discovered ?? '')
  }

  async function open() {
    const root = await selected()
    if (!root) {
      await switcher.close()
      return null
    }
    const current = switcher.current()
    return current?.config.root === root ? current : switcher.switchTo(root)
  }

  const session = () => serialize(open)

  async function list() {
    const { roots, error } = await known()
    const active = await selected()
    let failure = error
    try {
      await session()
    } catch (cause) {
      failure = safeMessage(cause)
    }
    const projects = roots.map((root) => ({ id: root, name: basename(root) || root }))
    return { projects, active, error: failure }
  }

  function select(input) {
    return serialize(async () => {
      const id = String(input?.id ?? '')
      // The panel only picks from the configured list; it cannot name a path.
      if (id && !(await known()).roots.includes(id)) {
        return { error: 'Unknown project' }
      }
      try {
        // Selecting the active project again rereads its hub file.
        await (id ? switcher.switchTo(id) : switcher.close())
      } catch (cause) {
        return { error: safeMessage(cause) }
      }
      await orca.storage.set(STORAGE_KEY, id)
      return { error: null }
    })
  }

  /** Without a project, the database env file setting is the only connection. */
  async function settingsHealth() {
    const none = { project: null, components: [], error: null }
    const envFile = await setting('envFile')
    if (!envFile) {
      return none
    }
    let status = 'ok'
    try {
      const reader = await openReader(envFile)
      try {
        await reader.tickets(1)
      } finally {
        await reader.close()
      }
    } catch (error) {
      if (error instanceof MissingDsnError) {
        return none
      }
      status = 'down'
    }
    return { ...none, project: 'Database env file', components: [{ component: 'postgres', status }] }
  }

  async function health() {
    try {
      const active = await session()
      if (!active) {
        return await settingsHealth()
      }
      const { root } = active.config
      return { project: basename(root) || root, components: await active.health({ timeoutMs: PROBE_TIMEOUT_MS }), error: null }
    } catch (cause) {
      return { project: null, components: [], error: safeMessage(cause) }
    }
  }

  orca.panels.handle('projects', list)
  orca.panels.handle('switchProject', select)
  orca.panels.handle('health', health)

  return { session, selected, health }
}
