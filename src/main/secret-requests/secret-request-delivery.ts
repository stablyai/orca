// Never logs or returns the value.
import { readdir, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { Project, ProjectUpdateArgs } from '../../shared/project/project-types'
import type { SecretRequestCard } from '../../shared/secret-requests/secret-request-contract'
import { rememberKnownSecret } from '../../shared/observability/known-secret-redaction'
import { stageCredentialFile } from '../credentials/credential-file-io'
import { getHostProjectSecretBindingStore } from '../credentials/project-secrets/host-project-secret-binding-store'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import type { SecretRequestTarget } from './secret-request-registry'

// Long enough for the requester to read it; it is in the vault when kept.
export const SECRET_REQUEST_FILE_TTL_MS = 10 * 60_000

export type SecretRequestKeepers = {
  listProjects: () => Project[]
  updateProject: (projectId: string, updates: ProjectUpdateArgs['updates']) => Project
  /** Refuses when the bot no longer belongs to `projectId`. */
  grantBotSecret: (botId: string, projectId: string, name: string) => Promise<void>
}

export function secretRequestFolder(): string {
  return join(getProfileUserDataPath(), 'secret-requests')
}

/** Declares the name on the project, so its terminals and agents get it from the vault. */
function declareProjectSecret(
  keepers: SecretRequestKeepers,
  projectId: string,
  name: string
): void {
  // Read and written in one tick: an overlapping approval's declaration is never replaced.
  const project = keepers.listProjects().find((entry) => entry.id === projectId)
  if (!project) {
    throw new Error('Project not found on this host.')
  }
  const declarations = project.config?.secretDeclarations ?? []
  if (!declarations.some((entry) => entry.name === name)) {
    keepers.updateProject(project.id, {
      config: { ...project.config, secretDeclarations: [...declarations, { name }] }
    })
  }
}

async function keep(
  keepers: SecretRequestKeepers,
  target: SecretRequestTarget,
  name: string,
  value: string
): Promise<void> {
  if (target.scope !== 'project' && target.scope !== 'bot') {
    return
  }
  const project = keepers.listProjects().find((entry) => entry.id === target.projectId)
  if (!project) {
    throw new Error('Project not found on this host.')
  }
  // Sealing first: a host without an encrypted store refuses before the project changes.
  await getHostProjectSecretBindingStore().setBinding(
    { projectId: project.id, name, kind: 'host-vault', literalValue: value },
    project.config?.secretConnectors ?? {}
  )
  try {
    declareProjectSecret(keepers, project.id, name)
  } catch (error) {
    const removed = await getHostProjectSecretBindingStore()
      .deleteBinding(project.id, name)
      .then(
        () => true,
        () => false
      )
    if (removed) {
      throw error
    }
    // The card shows this text: it must not read as if nothing was kept.
    const reason = error instanceof Error ? error.message : String(error)
    throw new Error(
      `${reason} The value stayed sealed on this host and could not be removed; it applies once ${name} is declared in the project.`,
      { cause: error }
    )
  }
  if (target.scope === 'bot') {
    await keepers.grantBotSecret(target.botId, project.id, name).catch((error: unknown) => {
      const reason = error instanceof Error ? error.message : String(error)
      throw new Error(`${reason} The value was kept in the project but not granted to the bot.`, {
        cause: error
      })
    })
  }
}

// Fixed text: the error names the file, and nothing about the value belongs in a log.
function removeStaged(path: string): Promise<void> {
  return rm(path, { force: true }).catch(() => {
    console.warn('[secret-requests] Could not remove a staged secret file; the next sweep retries.')
  })
}

async function sweep(folder: string, now: number): Promise<void> {
  const names = await readdir(folder).catch(() => [])
  await Promise.all(
    names.map(async (name) => {
      const path = join(folder, name)
      const info = await stat(path).catch(() => null)
      if (info && now - info.mtimeMs > SECRET_REQUEST_FILE_TTL_MS) {
        await removeStaged(path)
      }
    })
  )
}

/** Removes files an earlier run left, now and once the newest of them is past its time. */
export function sweepSecretRequestFiles(folder: string = secretRequestFolder()): void {
  void sweep(folder, Date.now())
  const later = setTimeout(() => void sweep(folder, Date.now()), SECRET_REQUEST_FILE_TTL_MS + 1_000)
  later.unref?.()
}

export function createSecretRequestDelivery(
  keepers: SecretRequestKeepers,
  folder: () => string = secretRequestFolder
) {
  return async (
    card: SecretRequestCard,
    target: SecretRequestTarget,
    value: string
  ): Promise<string> => {
    // Remembered first: a delivery that fails partway may still have sealed the value.
    rememberKnownSecret(card.name, value)
    const dir = folder()
    await sweep(dir, Date.now())
    const file = join(dir, card.id)
    // The file first: a host that can't make it private refuses before anything is kept.
    await stageCredentialFile(file, value, {
      createDirectory: true,
      requirePrivateWindowsFile: true
    })
    try {
      await keep(keepers, target, card.name, value)
    } catch (error) {
      await removeStaged(file)
      throw error
    }
    const forget = setTimeout(() => void removeStaged(file), SECRET_REQUEST_FILE_TTL_MS)
    forget.unref?.()
    return file
  }
}
