import { OrchestrationError } from '../../runtime/orchestration/orchestration-error'

/** The access check refused before an agent process or submission could start. */
export class ProjectAgentAccessError extends OrchestrationError {
  constructor(message: string) {
    super('project_agent_access_denied', message)
  }
}
