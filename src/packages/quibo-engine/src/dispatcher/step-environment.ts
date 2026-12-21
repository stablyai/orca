import type { EngineContext } from '../contracts/context'
import type { RunnerHost } from '../contracts/runner'

/** Resolves each step's own environment so a runner only ever sees that step's secrets. */
export function withStepEnvironments(context: EngineContext, runner: RunnerHost): RunnerHost {
  return {
    ...runner,
    async start(request) {
      const { environments } = context
      if (!environments) {
        return runner.start(request)
      }
      const actor = { kind: 'engine', memberId: null, machineId: null, role: 'owner' } as const
      const workflow = request.ticket.workflowName
        ? await context.workflows.get(actor, request.ticket.workflowName)
        : null
      const stepIndex = Math.max(
        0,
        workflow?.steps.findIndex((s) => s.name === request.step.name) ?? 0
      )
      const environment = await environments.resolveForStep({
        ticketId: request.ticket.id,
        claimNumber: request.claimNumber,
        stepIndex,
        stepName: request.step.name,
        memberId: null
      })
      return runner.start({ ...request, environment })
    }
  }
}
