import { mkdir, open, readFile, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { readUserClaudeConfigDir } from '../../../claude-accounts/profiles/claude-profile-paths'
import {
  mergeClaudeProfileState,
  selectUnattendedClaudeState
} from '../../../claude-accounts/profiles/setup/claude-profile-state'
import { updateClaudeGlobalConfig } from '../../../claude/configuration/claude-folder-trust-file'
import { runSerializedForClaudeConfig } from '../../../claude/configuration/claude-global-config-lock'
import { claudeGlobalConfigFile } from '../../../mcp-servers/agent-configs/agent-mcp-config-locations'

/** A coordinator's Claude home on this host starts past Claude's first-run screens: its workers
 *  run unattended, so a theme picker nobody answers would keep them from ever starting. */
export async function prepareWorkerClaudeHome(home: string): Promise<void> {
  await mkdir(home, { recursive: true, mode: 0o700 })
  try {
    const context = { homeDir: homedir(), env: process.env, platform: process.platform }
    const source = await claudeGlobalConfigFile(context, readUserClaudeConfigDir(process.env))
    await seedClaudeState(
      await claudeGlobalConfigFile(context, home),
      selectUnattendedClaudeState(await readClaudeState(source))
    )
  } catch {
    console.warn(
      '[orchestration] could not seed a worker Claude home; Claude may show first-run screens'
    )
  }
}

async function seedClaudeState(target: string, shared: Record<string, unknown>): Promise<void> {
  const contents = `${JSON.stringify(mergeClaudeProfileState({}, shared), null, 2)}\n`
  // Never replaces a file Claude wrote meanwhile: that one gets the state merged in instead.
  const created = await runSerializedForClaudeConfig(target, () =>
    createExclusively(target, contents)
  )
  if (!created) {
    await updateClaudeGlobalConfig(target, (current) => {
      const config = mergeClaudeProfileState(current, shared)
      return JSON.stringify(config) === JSON.stringify(current)
        ? { kind: 'unchanged' }
        : { kind: 'changed', config }
    })
  }
}

async function readClaudeState(file: string): Promise<Record<string, unknown>> {
  try {
    const value: unknown = JSON.parse(await readFile(file, 'utf8'))
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value))
      : {}
  } catch {
    return {}
  }
}

/** Creates `file` only when it does not exist yet; false when something else made it first. */
async function createExclusively(file: string, contents: string): Promise<boolean> {
  const handle = await open(file, 'wx', 0o600).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'EEXIST') {
      return null
    }
    throw error
  })
  if (!handle) {
    return false
  }
  try {
    await handle.writeFile(contents)
    return true
  } catch (error) {
    await handle.close().catch(() => {})
    await rm(file, { force: true })
    throw error
  } finally {
    await handle.close().catch(() => {})
  }
}
