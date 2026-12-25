// Never logs or returns the value.
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import type { Project, ProjectUpdateArgs } from '../../shared/project/project-types'
import type { SecretRequestCard } from '../../shared/secret-requests/secret-request-contract'
import { rememberKnownSecret } from '../../shared/observability/known-secret-redaction'
import { stageCredentialFile } from '../credentials/credential-file-io'
import { getHostProjectSecretBindingStore } from '../credentials/project-secrets/host-project-secret-binding-store'
import type { SecretRequestTarget } from './secret-request-registry'
import {
  liveStagedFiles,
  removeStaged,
  SECRET_REQUEST_FILE_TTL_MS,
  secretRequestFolder,
  sweepStaged
} from './secret-request-files'
import { errorMessage } from '../../shared/errors/error-message'

export type SecretRequestKeepers = {
  listProjects: () => Project[]
  updateProject: (projectId: string, updates: ProjectUpdateArgs['updates']) => Project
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
    // No rollback: deleting by name could drop a binding another write stored meanwhile.
    const reason = errorMessage(error)
    throw new Error(
      `${reason} The value is sealed on this host as ${name}, replacing any earlier value; it applies once ${name} is declared in the project.`,
      { cause: error }
    )
  }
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
    await sweepStaged(dir, Date.now())
    // A name per attempt: an earlier attempt's pending removal can't delete a retry's file.
    const file = join(dir, `${card.id}-${randomBytes(8).toString('hex')}`)
    // The file first: a host that can't make it private refuses before anything is kept.
    // Protected before staging: the file is visible to another request's sweep before staging returns.
    liveStagedFiles.add(file)
    try {
      await stageCredentialFile(file, value, {
        createDirectory: true,
        requirePrivateWindowsFile: true
      })
    } catch (error) {
      // Staging can fail after publishing the file, so it is removed here too.
      liveStagedFiles.delete(file)
      await removeStaged(file)
      throw error
    }
    // Timed from staging: however long keeping takes doesn't extend the file's life.
    let removed = false
    const forget = setTimeout(() => {
      removed = true
      liveStagedFiles.delete(file)
      void removeStaged(file)
    }, SECRET_REQUEST_FILE_TTL_MS)
    forget.unref?.()
    try {
      await keep(keepers, target, card.name, value)
    } catch (error) {
      clearTimeout(forget)
      liveStagedFiles.delete(file)
      await removeStaged(file)
      throw error
    }
    if (removed) {
      // Only a kept scope gets here: keeping is what can outlast the file.
      throw new Error(
        `The value is sealed on this host as ${card.name}, but its file expired before it was handed over; the project's terminals and agents get it from the vault.`
      )
    }
    return file
  }
}
