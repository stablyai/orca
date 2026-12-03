import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { createNonSecureContextUuid } from '../../../../shared/identifiers/non-secure-context-uuid'
import { workflowId } from '../../../../shared/pipelines/v3/workflow-contract'
import {
  WorkflowDraftAuthoring,
  type WorkflowAuthoringResult,
  WorkflowComponentProposal
} from '../../../../shared/pipelines/v3/workflow-authoring-contract'
import type { PipelineJsonObject } from '../../../../shared/pipelines/v3/canonical-json'
import { CanvasDisclosure, CanvasJsonField, CanvasTextField } from './PipelineCanvasFields'
import {
  addCommandStage,
  canAddCommandStage,
  canPlaceCommandProposal,
  mergeCommandSchemas,
  newWorkflowProposalDraft
} from './workflow-command-document'
import {
  jsonList,
  canvasItemKey,
  jsonObject,
  jsonString,
  readCanvasDocument,
  type CanvasDocument
} from './workflow-canvas-document'

export function PipelineWorkflowProposals({
  canvas,
  generation,
  commandAvailable,
  disabled,
  onChange,
  onOpenStage,
  onRefine
}: {
  canvas: CanvasDocument
  generation?: Pick<WorkflowAuthoringResult, 'author' | 'diagnostics'>
  commandAvailable: boolean
  disabled: boolean
  onChange: (text: string) => void
  onOpenStage: (id: string) => void
  onRefine: (id: string) => void
}) {
  const t = useTranslate()
  const raw = jsonObject(canvas.document.authoring)
  const proposals = jsonList(raw.proposals)
  const parsed = WorkflowDraftAuthoring.safeParse(raw).data
  const diagnostics = generation?.diagnostics ?? []
  const keys = new Map<string, number>()

  function update(index: number, patch: PipelineJsonObject) {
    onChange(
      JSON.stringify({
        ...canvas.document,
        authoring: {
          ...raw,
          proposals: proposals.map((item, at) =>
            at === index ? { ...jsonObject(item), ...patch } : item
          )
        }
      })
    )
  }

  function prepare(proposal: WorkflowComponentProposal) {
    if (canAttach(proposal.id)) {
      onChange(addCommandStage(canvas, proposal.id, proposal))
      onOpenStage(proposal.id)
      return
    }
    if (!parsed) {
      return
    }
    const id = jsonString(canvas.document.draftId)
    const draftId = `${id.slice(0, 80)}-command-${createNonSecureContextUuid()}`
    const next = readCanvasDocument(
      newWorkflowProposalDraft(jsonString(canvas.document.projectId), draftId, draftId, {
        ...parsed,
        proposals: parsed.proposals.map(
          ({ afterStageId: _after, beforeStageId: _before, ...item }) => item
        )
      })
    )
    if (next) {
      const { afterStageId: _after, beforeStageId: _before, ...standalone } = proposal
      onChange(addCommandStage(next, proposal.id, standalone))
      onOpenStage(proposal.id)
    }
  }

  function canAttach(id: string) {
    return canAddCommandStage(canvas) && canvas.stages.every((stage) => jsonObject(stage).id !== id)
  }

  return (
    <fieldset
      disabled={disabled}
      className="min-w-0 space-y-3 rounded-md border bg-card p-3 text-card-foreground"
    >
      <div className="space-y-1">
        <h3 className="text-sm font-semibold">
          {jsonString(raw.title) || t('pipelines.ai.generatedPlan', 'Generated plan')}
        </h3>
        {generation && (
          <p className="break-all text-xs text-muted-foreground">
            {t('pipelines.ai.generatedWith', 'Generated with {{agent}} · {{model}}', {
              agent: generation.author.agent,
              model: generation.author.model
            })}
          </p>
        )}
        {raw.description && (
          <p className="whitespace-pre-wrap break-words text-sm">{jsonString(raw.description)}</p>
        )}
      </div>
      {raw.sourceDescription && raw.sourceDescription !== raw.description && (
        <CanvasDisclosure label={t('pipelines.ai.originalRequest', 'Original request')}>
          <p className="whitespace-pre-wrap break-words text-sm">
            {jsonString(raw.sourceDescription)}
          </p>
        </CanvasDisclosure>
      )}
      {canvas.stages.length === 0 && (
        <p className="text-sm text-muted-foreground">
          {t(
            'pipelines.ai.noGraph',
            'The model returned no runnable graph. Prepare a proposed stage or add a stage before publishing.'
          )}
        </p>
      )}
      {!!diagnostics.length && (
        <ul
          className="space-y-1 border-l pl-3 text-sm text-muted-foreground"
          aria-label={t('pipelines.ai.diagnostics', 'Authoring diagnostics')}
        >
          {diagnostics.map((issue) => (
            <li key={canvasItemKey(keys, JSON.stringify(issue))} className="break-words">
              {(issue.stageId || issue.proposalId) && (
                <code>{[issue.stageId, issue.proposalId].filter(Boolean).join(' · ')} </code>
              )}
              {issue.message}
            </li>
          ))}
        </ul>
      )}
      {proposals.map((item, index) => {
        const proposal = jsonObject(item)
        const implementation = jsonObject(proposal.implementation)
        const suggested = WorkflowComponentProposal.safeParse(proposal).data
        const id = jsonString(proposal.id)
        const script = implementation.kind === 'script'
        const argv = implementation.kind === 'argv'
        const questions = jsonList(proposal.questions).filter((value) => typeof value === 'string')
        const applied = Object.hasOwn(jsonObject(canvas.document.commands), id)
        const attach = canAttach(id)
        const placementMissing = attach && suggested && !canPlaceCommandProposal(canvas, suggested)
        const schemaConflict = attach && suggested && !mergeCommandSchemas(canvas, suggested.$defs)
        return (
          <details key={canvasItemKey(keys, id)} className="space-y-3 rounded-md border p-3">
            <summary className="cursor-pointer break-words text-sm font-medium">
              {t('pipelines.ai.suggestedComponent', 'Proposed Command')} ·{' '}
              {jsonString(proposal.title) || id}
              {proposal.afterStageId &&
                ` · ${t('pipelines.ai.afterStage', 'After {{stage}} succeeds', { stage: jsonString(proposal.afterStageId) })}`}
              {proposal.beforeStageId &&
                ` · ${t('pipelines.ai.beforeStage', 'Before {{stage}}', { stage: jsonString(proposal.beforeStageId) })}`}
            </summary>
            <CanvasTextField
              label={t('pipelines.ai.componentDescription', 'Component description')}
              value={jsonString(proposal.description)}
              maxLength={4000}
              multiline
              onChange={(description) => update(index, { description })}
            />
            {questions.length > 0 && (
              <div className="space-y-1">
                <p className="text-sm font-medium">
                  {t('pipelines.ai.questions', 'Questions to resolve')}
                </p>
                <ul className="list-disc space-y-1 pl-4 text-sm">
                  {questions.map((question, at) => (
                    <li key={`${at}:${question}`}>{question}</li>
                  ))}
                </ul>
              </div>
            )}
            {(argv || script) && (
              <CanvasTextField
                label={t('pipelines.ai.executableName', 'Executable name')}
                value={jsonString(implementation.program)}
                code
                maxLength={128}
                onChange={(program) =>
                  update(index, { implementation: { ...implementation, program } })
                }
              />
            )}
            {(argv || (script && implementation.argv)) && (
              <CanvasJsonField
                key={JSON.stringify(implementation.argv)}
                label={t('pipelines.command.argv', 'Arguments (JSON array)')}
                value={implementation.argv ?? []}
                onChange={(args) =>
                  update(index, { implementation: { ...implementation, argv: args } })
                }
              />
            )}
            {!argv && (
              <CanvasTextField
                label={
                  script
                    ? t('pipelines.ai.scriptCode', 'Script code')
                    : t('pipelines.ai.commandIntent', 'Command intent')
                }
                value={jsonString(script ? implementation.text : implementation.description)}
                code={script}
                multiline
                maxLength={script ? 16000 : 4000}
                onChange={(value) =>
                  update(index, {
                    implementation: { ...implementation, [script ? 'text' : 'description']: value }
                  })
                }
              />
            )}
            <CanvasDisclosure
              label={t('pipelines.ai.proposalDetails', 'Prerequisites and schemas')}
            >
              <CanvasTextField
                label={t('pipelines.ai.componentName', 'Component name')}
                value={jsonString(proposal.title)}
                maxLength={120}
                onChange={(title) => update(index, { title })}
              />
              {script && (
                <CanvasTextField
                  label={t('pipelines.ai.scriptLanguage', 'Script language')}
                  value={jsonString(implementation.language)}
                  maxLength={64}
                  onChange={(language) =>
                    update(index, { implementation: { ...implementation, language } })
                  }
                />
              )}
              {(
                [
                  ['inputSchema', t('pipelines.canvas.inputSchema', 'Input schema')],
                  ['outputSchema', t('pipelines.canvas.outputSchema', 'Output schema')],
                  ['$defs', t('pipelines.canvas.defs', 'Shared schemas')],
                  ['dependencies', t('pipelines.ai.dependencies', 'Dependencies')],
                  ['settings', t('pipelines.command.executionSettings', 'Execution')]
                ] as const
              ).map(([key, label]) => (
                <CanvasJsonField
                  key={`${key}:${JSON.stringify(proposal[key])}`}
                  label={label}
                  value={proposal[key] ?? {}}
                  onChange={(value) => update(index, { [key]: value })}
                />
              ))}
            </CanvasDisclosure>
            {script && (
              <Button
                size="sm"
                variant="outline"
                disabled={disabled || !workflowId.safeParse(id).success}
                onClick={() => {
                  const url = URL.createObjectURL(
                    new Blob([jsonString(implementation.text)], { type: 'text/plain' })
                  )
                  const link = document.createElement('a')
                  link.href = url
                  link.download = `${id}.txt`
                  link.click()
                  setTimeout(() => URL.revokeObjectURL(url), 1000)
                }}
              >
                {t('pipelines.ai.downloadScript', 'Download script')}
              </Button>
            )}
            <div className="space-y-2">
              {schemaConflict && (
                <p role="alert" className="text-sm text-destructive">
                  {t(
                    'pipelines.ai.schemaConflict',
                    'This proposal redefines a shared schema. Give it a distinct name before preparing the stage.'
                  )}
                </p>
              )}
              {!commandAvailable && (
                <p className="text-sm text-muted-foreground">
                  {t(
                    'pipelines.command.unavailable',
                    'This host does not advertise workspace Command execution.'
                  )}
                </p>
              )}
              {placementMissing && (
                <p role="status" className="text-sm text-muted-foreground">
                  {t(
                    'pipelines.ai.needsPredecessor',
                    'Prepare the preceding Command and check its accepted transition first.'
                  )}
                </p>
              )}
              {!suggested && (
                <p role="alert" className="text-sm text-destructive">
                  {t(
                    'pipelines.ai.invalidProposal',
                    'Review the executable, arguments and schemas before preparing this Command.'
                  )}
                </p>
              )}
              <div className="flex flex-wrap gap-2">
                {applied ? (
                  <Button size="sm" variant="outline" onClick={() => onOpenStage(id)}>
                    {t('pipelines.ai.openCommand', 'Open Command inspector')}
                  </Button>
                ) : (
                  <>
                    {commandAvailable && (
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={
                          disabled || !suggested || Boolean(schemaConflict || placementMissing)
                        }
                        onClick={() => suggested && prepare(suggested)}
                      >
                        {attach
                          ? t('pipelines.ai.prepareCommand', 'Prepare Command stage')
                          : t('pipelines.ai.separateCommand', 'Prepare in a new Command draft')}
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={disabled}
                      onClick={() => onRefine(id)}
                    >
                      {t('pipelines.ai.refine', 'Refine with AI')}
                    </Button>
                  </>
                )}
              </div>
            </div>
          </details>
        )
      })}
    </fieldset>
  )
}
