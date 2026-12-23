import { lstat, realpath, unlink } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
import { EngineError, type RunRequest } from '../../contracts'
import { redactSecrets } from '../../redaction'
import type { Exec } from './orca-cli'
import { promptFor } from './session-view'

export type RunWorkspace = {
  selector: string
  path: string
  branch: string | null
  /** Orca's own setup script may be installing in it right now. */
  setupMayRun?: boolean
}

const INSTALL = ['install', '--frozen-lockfile', '--prefer-offline']
// A cold store also downloads and compiles native modules.
const INSTALL_TIMEOUT_MS = 15 * 60_000

const NEVER_LINK =
  "Never symlink or junction another checkout's node_modules into this one: an install through " +
  "the link rewrites that checkout's dependencies."

const exists = async (path: string) => (await lstat(path).catch(() => null)) !== null

/** Drops a node_modules link (or Windows junction) that leaves the workspace; never its target. */
export async function removeForeignNodeModules(workspace: string): Promise<boolean> {
  const modules = join(workspace, 'node_modules')
  if (!(await lstat(modules).catch(() => null))?.isSymbolicLink()) {
    return false
  }
  const target = await realpath(modules).catch(() => null)
  if (target) {
    const path = relative(await realpath(workspace), target)
    if (path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path)) {
      return false
    }
  }
  // unlink, not rm: it cannot recurse into the other checkout.
  await unlink(modules)
  console.warn(
    `[runner] removed a node_modules link to ${target ?? 'a missing folder'}: ${modules}`
  )
  return true
}

/** Gives the workspace its own dependencies; returns what the agent must know about them. */
export async function prepareDependencies(
  exec: Exec,
  workspace: string,
  /** `if-missing` leaves a folder's existing install alone; `skip` is for when Orca's setup runs. */
  install: 'always' | 'if-missing' | 'skip'
): Promise<string> {
  if (!(await exists(join(workspace, 'package.json')))) {
    return ''
  }
  await removeForeignNodeModules(workspace)
  if (!(await exists(join(workspace, 'pnpm-lock.yaml')))) {
    return NEVER_LINK
  }
  const command = `\`pnpm ${INSTALL.join(' ')}\``
  const rule = `If dependencies are missing or outdated, run ${command} in this checkout. ${NEVER_LINK}`
  if (install === 'skip') {
    return `A setup script may still be installing dependencies in this checkout. ${rule}`
  }
  if (install === 'if-missing' && (await exists(join(workspace, 'node_modules')))) {
    return rule
  }
  // No terminal is attached to confirm replacing an outdated node_modules.
  const args = [...INSTALL, '--config.confirm-modules-purge=false']
  const result = await exec('pnpm', args, workspace, undefined, INSTALL_TIMEOUT_MS).catch(
    (error: unknown) => ({ code: null, stdout: String(error) })
  )
  if (result.code === 0) {
    return `This checkout has its own installed dependencies. ${rule}`
  }
  // The agent can still work, and may be the one to fix the install.
  console.error(
    `[runner] pnpm install failed (exit ${result.code}) in ${workspace}: ${redactSecrets(result.stdout).slice(-2000)}`
  )
  return `Installing this checkout's dependencies failed. ${rule}`
}

/** The agent's prompt, once its workspace has dependencies and the claim outlived the install. */
export async function preparedPrompt(
  exec: Exec,
  request: RunRequest,
  workspace: Pick<RunWorkspace, 'path' | 'setupMayRun'>
): Promise<string> {
  const install = workspace.setupMayRun ? 'skip' : request.project.repo ? 'always' : 'if-missing'
  const note = await prepareDependencies(exec, workspace.path, install)
  if (!(await request.holdsClaim())) {
    throw new EngineError('claim-lost', 'the claim is no longer held')
  }
  return note ? `${promptFor(request)}\n\n${note}` : promptFor(request)
}
