import { useTranslate } from '@/i18n/use-translate'
import { assertObjectSchema } from '../../../../shared/pipelines/v3/data-schema'
import type { WorkflowPreviewResult } from '../../../../shared/pipelines/v3/workflow-preview'
import { workflowLaunchReason } from './workflow-publication-diagnostics'
import { workflowCommandStage } from '../../../../shared/pipelines/v3/workflow-command-profile'

export function PipelineWorkflowPreview({ preview }: { preview: WorkflowPreviewResult }) {
  const t = useTranslate()
  const { plan, receipt } = preview
  const params = assertObjectSchema(plan.inputSchema, plan.$defs)
  return (
    <div className="space-y-4 rounded-md border p-4 text-sm">
      <div>
        <h3 className="font-semibold">
          {t('pipelines.workflow.previewRevision', 'Preview version {{version}}', {
            version: receipt.key.version
          })}
        </h3>
        <p className="break-all font-mono text-xs text-muted-foreground">
          {receipt.compiledDigest}
        </p>
      </div>
      <section className="space-y-1">
        <h4 className="font-medium">{t('pipelines.workflow.parameters', 'Run parameters')}</h4>
        {Object.entries(params.properties).map(([key, schema]) => (
          <div key={key} className="break-words">
            <span className="font-mono">{key}</span>{' '}
            <span className="text-muted-foreground">
              {params.required.has(key)
                ? t('pipelines.workflow.required', 'required')
                : t('pipelines.workflow.optional', 'optional')}
            </span>
            <p className="font-mono text-xs">{JSON.stringify(schema)}</p>
          </div>
        ))}
        {Object.keys(params.properties).length === 0 && (
          <p className="text-muted-foreground">
            {t('pipelines.workflow.noParameters', 'No run parameters')}
          </p>
        )}
      </section>
      <section
        className="space-y-2"
        aria-label={t('pipelines.canvas.potential', 'Potential routes')}
      >
        <h4 className="font-medium">{t('pipelines.workflow.stages', 'Stages and transitions')}</h4>
        <p className="text-muted-foreground">
          {t('pipelines.workflow.isolation', 'Workspace isolation · reuse run workspace')}
        </p>
        {plan.stages.map((stage) => {
          const selected = preview.stages.find(({ stageId }) => stageId === stage.id)
          const bindings = Object.entries(stage.inputs)
          return (
            <div key={stage.id} className="space-y-1 border-t pt-2">
              <p className="break-words font-medium">
                {stage.id} ·{' '}
                {workflowCommandStage(stage) ? t('pipelines.command.stage', 'Command') : stage.kind}
                {stage.id === plan.entryStageId && (
                  <span className="text-muted-foreground">
                    {' '}
                    · {t('pipelines.workflow.entry', 'Entry')}
                  </span>
                )}
              </p>
              {selected?.executor && <p className="break-words">{selected.executor}</p>}
              {selected?.target && (
                <p className="break-words text-muted-foreground">{selected.target}</p>
              )}
              {selected?.state === 'unavailable' && (
                <p className="break-words text-muted-foreground">
                  {workflowLaunchReason(selected.reason, t)}
                </p>
              )}
              <ul className="space-y-1 text-muted-foreground">
                <li>
                  {stage.acceptance.ownerGate
                    ? t('pipelines.workflow.ownerRequired', 'Owner approval required')
                    : t('pipelines.workflow.ownerNone', 'Automatic acceptance')}
                </li>
                {stage.kind === 'model' && (
                  <>
                    <li>
                      {stage.independent
                        ? t('pipelines.workflow.reviewIndependent', 'Independent review')
                        : t(
                            'pipelines.workflow.reviewShared',
                            'Shared implementation context permitted'
                          )}
                    </li>
                    <li>
                      {stage.executor.session.kind === 'fresh'
                        ? t('pipelines.workflow.sessionFresh', 'Fresh session')
                        : t('pipelines.workflow.sessionReuse', 'Reuse session group {{group}}', {
                            group: stage.executor.session.groupId
                          })}
                    </li>
                  </>
                )}
              </ul>
              {bindings.length > 0 && (
                <dl className="break-words font-mono text-xs">
                  {bindings.map(([key, binding]) => (
                    <div key={key}>
                      <dt className="inline">{key} ← </dt>
                      <dd className="inline">
                        {binding.from === 'runInput'
                          ? t('pipelines.ai.fromRun', 'Run input · {{key}}', binding)
                          : `${binding.stageId}.${binding.key}`}
                      </dd>
                      {binding.default !== undefined && (
                        <dd>
                          {t(
                            'pipelines.workflow.parameterDefault',
                            '{{key}} defaults to {{value}}',
                            {
                              key,
                              value: JSON.stringify(binding.default)
                            }
                          )}
                        </dd>
                      )}
                    </div>
                  ))}
                </dl>
              )}
              {preview.commands?.[stage.id] && (
                <details className="space-y-1">
                  <summary className="cursor-pointer font-medium">
                    {t('pipelines.command.definition', 'Pinned Command definition')}
                  </summary>
                  <pre className="max-h-80 overflow-auto scrollbar-sleek whitespace-pre-wrap break-all font-mono text-xs">
                    {JSON.stringify(preview.commands[stage.id], null, 2)}
                  </pre>
                  {!selected || selected.state !== 'available' || selected.targetPin ? null : (
                    <p className="text-xs text-muted-foreground">
                      {t(
                        'pipelines.command.workspaceChecks',
                        'The executable was checked on this host. Orca checks the directory and script in the selected workspace at launch.'
                      )}
                    </p>
                  )}
                </details>
              )}
              <ul>
                {stage.edges.map(({ id, on, to, when }) => (
                  <li key={id} className="break-words">
                    {on} → {'stageId' in to ? to.stageId : to.end}
                    {when && <code className="ml-2 text-xs">{JSON.stringify(when)}</code>}
                  </li>
                ))}
              </ul>
            </div>
          )
        })}
      </section>
      <section className="space-y-1">
        <h4 className="font-medium">
          {t('pipelines.workflow.changes', 'Changes from published version')}
        </h4>
        {preview.changes.length > 0 ? (
          <ul className="space-y-1 text-muted-foreground">
            {preview.changes.map(({ area, id, change }) => (
              <li key={`${area}/${id}`} className="break-words">
                {change} · {area} · {id}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-muted-foreground">
            {t('pipelines.workflow.noChanges', 'No structural changes')}
          </p>
        )}
      </section>
    </div>
  )
}
