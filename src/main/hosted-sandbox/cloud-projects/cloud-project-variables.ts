// Values for a linked Cloud project: project (shared), personal, or one workspace (thread). Write-only:
// a value passes through to Orca Cloud in a PUT body and is never kept, returned or logged here.
import type {
  OrcaCloudProjectVariables,
  OrcaCloudVariableTarget
} from '../../../shared/hosted-sandbox/cloud-project-api'
import { CLOUD_PROJECT_VARIABLE_NAME } from '../../../shared/hosted-sandbox/cloud-project-wire'
import { cloudSecretValueError } from '../../../shared/cloud-secrets/cloud-secret-rules'
import type { HostedEnvironmentUserError } from '../environments/hosted-environment-http'
import type { CloudProjectClient } from './cloud-project-client'

export function createCloudProjectVariables(deps: {
  client: () => CloudProjectClient
  /** The linked Cloud project's id; throws when the project isn't linked. */
  linkedIdOf: (projectId: string) => string
  userError: (code: string, reason: string) => HostedEnvironmentUserError
  isNotFound: (error: unknown) => boolean
}) {
  const checkName = (name: string): void => {
    if (!CLOUD_PROJECT_VARIABLE_NAME.test(name)) {
      throw deps.userError('invalid_request', 'invalid_name')
    }
  }

  async function variables(projectId: string): Promise<OrcaCloudProjectVariables> {
    const view = await deps.client().variables(deps.linkedIdOf(projectId))
    return {
      variables: view.variables,
      canWriteProject: view.canWrite.project,
      canWrite: {
        project: view.canWrite.project,
        personal: view.canWrite.personal,
        thread: view.canWrite.thread
      }
    }
  }

  async function setVariable(
    projectId: string,
    name: string,
    value: string,
    target?: OrcaCloudVariableTarget
  ): Promise<{ name: string }> {
    checkName(name)
    const refused = cloudSecretValueError(name, value)
    if (refused) {
      throw deps.userError('invalid_request', refused)
    }
    await deps.client().putVariable(deps.linkedIdOf(projectId), name, value, target)
    return { name }
  }

  async function removeVariable(
    projectId: string,
    name: string,
    target?: OrcaCloudVariableTarget
  ): Promise<{ name: string }> {
    checkName(name)
    try {
      await deps.client().deleteVariable(deps.linkedIdOf(projectId), name, target)
    } catch (error) {
      // Already gone is what the person asked for.
      if (!deps.isNotFound(error)) {
        throw error
      }
    }
    return { name }
  }

  return { variables, setVariable, removeVariable }
}
