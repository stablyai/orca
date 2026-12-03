import type { WorkflowRefinementReply } from '../../../../shared/pipelines/v3/workflow-refinement-contract'
import { jsonList, jsonObject, type CanvasDocument } from './workflow-canvas-document'
import { editCommandStage, withCommandStarter } from './workflow-command-document'

export function refineCommandDraft(
  canvas: CanvasDocument,
  id: string,
  change: NonNullable<WorkflowRefinementReply['change']>
) {
  if (change.kind === 'proposal') {
    const authoring = jsonObject(canvas.document.authoring)
    return JSON.stringify({
      ...canvas.document,
      authoring: {
        ...authoring,
        proposals: jsonList(authoring.proposals).map((item) => {
          const proposal = jsonObject(item)
          return proposal.id !== id
            ? item
            : {
                ...proposal,
                ...change.fields,
                ...(change.fields.settings && {
                  settings: { ...jsonObject(proposal.settings), ...change.fields.settings }
                })
              }
        })
      }
    })
  }
  const { implementation, settings, questions, ...stage } = change.fields
  const index = canvas.stages.findIndex((item) => jsonObject(item).id === id)
  const command = jsonObject(jsonObject(canvas.document.commands)[id])
  if (
    index === -1 ||
    !command.kind ||
    (command.kind === 'published' && (implementation || settings))
  ) {
    return undefined
  }
  const next = withCommandStarter(command, implementation)
  const authoring = jsonObject(canvas.document.authoring)
  const current =
    questions && authoring.proposals
      ? {
          ...canvas,
          document: {
            ...canvas.document,
            authoring: {
              ...authoring,
              proposals: jsonList(authoring.proposals).map((item) =>
                jsonObject(item).id === id ? { ...jsonObject(item), questions } : item
              )
            }
          }
        }
      : canvas
  return editCommandStage(
    current,
    index,
    id,
    settings ? { ...next, definition: { ...jsonObject(next.definition), ...settings } } : next,
    stage
  )
}
