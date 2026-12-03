import { useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { PipelineJsonObject } from '../../../../shared/pipelines/v3/canonical-json'
import { WorkflowCommandDefinition } from '../../../../shared/pipelines/v3/workflow-command-definition'
import {
  CanvasChoice,
  CanvasDisclosure,
  CanvasJsonField,
  CanvasTextField,
  canvasNumber
} from './PipelineCanvasFields'
import {
  commandOutputSchema,
  editCommandStage,
  mergeCommandSchemas,
  newCommandDefinition
} from './workflow-command-document'
import { jsonList, jsonObject, jsonString, type CanvasDocument } from './workflow-canvas-document'
import type { CanvasNode } from './workflow-canvas-graph'

import { PipelinePublishedCommandPicker } from './PipelinePublishedCommandPicker'
import { PipelineCommandFileFields } from './PipelineCommandFileFields'
import { PinnedReleaseScript } from './PipelineCommandScriptPreview'

export function PipelineCanvasCommandFields({
  canvas,
  node,
  runtimeId,
  available,
  disabled,
  onChange
}: {
  canvas: CanvasDocument
  node: CanvasNode
  runtimeId?: string
  available: boolean
  disabled?: boolean
  onChange: (text: string) => void
}) {
  const t = useTranslate()
  const projectId = jsonString(canvas.document.projectId)
  const command = jsonObject(jsonObject(canvas.document.commands)[node.id])
  const definition = jsonObject(command.definition)
  const program = jsonObject(definition.program)
  const script = jsonObject(definition.script)
  const proposal = jsonList(jsonObject(canvas.document.authoring).proposals)
    .map(jsonObject)
    .find(({ id }) => id === node.id)
  const implementation = jsonObject(proposal?.implementation)
  const draftScript =
    typeof command.draftScript === 'string'
      ? command.draftScript
      : !script.sha256 && implementation.kind === 'script'
        ? jsonString(implementation.text)
        : undefined
  const [browsePublished, setBrowsePublished] = useState(false)
  const result = jsonObject(definition.result)
  const kind = jsonString(result.kind) || 'exit'
  const verified =
    command.draftScript === undefined && WorkflowCommandDefinition.safeParse(definition).success
  const publishPin = command.kind === 'published' ? command : undefined
  const releaseKey = jsonObject(publishPin?.key)
  const pinValue = publishPin
    ? `${jsonString(publishPin.digest)}:${jsonString(publishPin.stageId)}`
    : ''

  const mode =
    browsePublished || publishPin ? 'published' : definition.script ? 'script' : 'program'
  const questions = jsonList(proposal?.questions).filter((value) => typeof value === 'string')

  function edit(patch: PipelineJsonObject, stage: PipelineJsonObject = {}) {
    onChange(
      editCommandStage(
        canvas,
        node.index,
        node.id,
        {
          ...command,
          kind: 'inline',
          definition: { ...definition, ...patch }
        },
        stage
      )
    )
  }

  function editResult(next: WorkflowCommandDefinition['result']) {
    edit(
      { result: next },
      next.kind === 'json' && kind === 'json'
        ? {}
        : {
            outputSchema: commandOutputSchema(next)
          }
    )
  }

  return (
    <fieldset disabled={disabled} className="min-w-0 space-y-2">
      <CanvasChoice
        label={t('pipelines.command.runMode', 'Run mode')}
        value={mode}
        disabled={disabled}
        options={[
          ['program', t('pipelines.command.runProgram', 'Run an executable')],
          ['script', t('pipelines.command.runScript', 'Run a workspace script')],
          ...(runtimeId
            ? ([['published', t('pipelines.command.reuse', 'Reuse a published Command')]] as const)
            : [])
        ]}
        onChange={(next) => {
          setBrowsePublished(next === 'published')
          if (next === 'published') {
            return
          }
          const { script: existing, ...rest } = publishPin ? newCommandDefinition() : definition
          const { draftScript: _draft, ...custom } = publishPin ? {} : command
          onChange(
            editCommandStage(
              canvas,
              node.index,
              node.id,
              {
                ...custom,
                ...(next === 'script' &&
                  command.draftScript !== undefined && { draftScript: command.draftScript }),
                kind: 'inline',
                definition:
                  next === 'script'
                    ? { ...rest, script: existing ?? { path: '', sha256: '' } }
                    : rest
              },
              {}
            )
          )
        }}
      />
      <p role="status" className="text-xs text-muted-foreground">
        {mode === 'published' && !publishPin
          ? t(
              'pipelines.command.chooseVersion',
              'Choose the exact published stage and version to use.'
            )
          : !available
            ? t(
                'pipelines.command.requiresLocalGit',
                'Command stages require a managed local Git workspace on Apple silicon.'
              )
            : publishPin || verified
              ? t(
                  'pipelines.command.readyToValidate',
                  'Save this draft and validate the exact definition before publishing.'
                )
              : mode === 'script'
                ? t(
                    'pipelines.command.needsScriptPins',
                    'Pin the executable and the workspace script to prepare this Command.'
                  )
                : t(
                    'pipelines.command.needsProgramPin',
                    'Pin the installed executable to prepare this Command.'
                  )}
      </p>
      {questions.length > 0 && (
        <ul className="list-disc space-y-1 pl-4 text-xs text-muted-foreground">
          {questions.map((question, index) => (
            <li key={`${index}:${question}`}>{question}</li>
          ))}
        </ul>
      )}
      {runtimeId && mode === 'published' && (
        <PipelinePublishedCommandPicker
          projectId={projectId}
          runtimeId={runtimeId}
          current={pinValue}
          disabled={disabled}
          onUse={(pin, release) => {
            const stage = release.plan.stages.find(({ id }) => id === pin.stageId)
            const $defs = mergeCommandSchemas(canvas, release.plan.$defs)
            if (!$defs || !stage || !Object.hasOwn(release.commands ?? {}, pin.stageId)) {
              return t(
                'pipelines.command.reuseConflict',
                'The selected command or its shared schemas could not be imported into this draft.'
              )
            }
            setBrowsePublished(false)
            onChange(
              editCommandStage(
                canvas,
                node.index,
                node.id,
                pin,
                {
                  inputSchema: stage.inputSchema,
                  outputSchema: stage.outputSchema
                },
                { $defs }
              )
            )
            return undefined
          }}
        />
      )}
      {publishPin ? (
        <>
          <p className="break-all font-mono text-xs">
            {t(
              'pipelines.command.publishedPin',
              '{{release}} · version {{version}} · {{stage}} · {{digest}}',
              {
                release: jsonString(releaseKey.id),
                version: String(releaseKey.version ?? ''),
                stage: jsonString(publishPin.stageId),
                digest: jsonString(publishPin.digest)
              }
            )}
          </p>
          {runtimeId && (
            <PinnedReleaseScript
              key={JSON.stringify([runtimeId, releaseKey, publishPin.digest, publishPin.stageId])}
              releaseKey={releaseKey}
              digest={jsonString(publishPin.digest)}
              stageId={jsonString(publishPin.stageId)}
              runtimeId={runtimeId}
            />
          )}
        </>
      ) : (
        mode !== 'published' && (
          <>
            <PipelineCommandFileFields
              key={`${jsonString(canvas.document.draftId)}:${node.id}`}
              document={canvas.document}
              program={program}
              script={definition.script ? script : undefined}
              draftScript={draftScript}
              programHint={jsonString(command.programHint)}
              disabled={disabled}
              argumentsField={
                <CanvasJsonField
                  key={JSON.stringify(definition.argv)}
                  label={t('pipelines.command.argv', 'Arguments (JSON array)')}
                  value={definition.argv ?? []}
                  help={t(
                    'pipelines.command.argvHelp',
                    'Optional. Enter arguments in order, for example ["--check", "src"].'
                  )}
                  onChange={(argv) => edit({ argv })}
                />
              }
              onEdit={(field, pin, prepared) => {
                if (field !== 'script' || !prepared) {
                  edit({ [field]: pin })
                  return
                }
                const { draftScript: _draft, ...current } = command
                onChange(
                  editCommandStage(
                    canvas,
                    node.index,
                    node.id,
                    {
                      ...current,
                      kind: 'inline',
                      definition: { ...definition, script: pin }
                    },
                    {}
                  )
                )
              }}
              onEditScript={(text) => {
                onChange(
                  editCommandStage(
                    canvas,
                    node.index,
                    node.id,
                    {
                      ...command,
                      kind: 'inline',
                      draftScript: text,
                      definition: { ...definition, script: { ...script, sha256: '' } }
                    },
                    {}
                  )
                )
              }}
            />
            <CanvasDisclosure label={t('pipelines.command.executionSettings', 'Execution')}>
              <div className="grid gap-3 sm:grid-cols-2">
                <CanvasTextField
                  label={t('pipelines.command.cwd', 'Workspace-relative working directory')}
                  value={jsonString(definition.cwd)}
                  code
                  help={t('pipelines.command.cwdHelp', 'Defaults to the workspace root (.).')}
                  onChange={(cwd) => edit({ cwd })}
                />
                <CanvasTextField
                  label={t('pipelines.command.timeout', 'Timeout (ms)')}
                  value={typeof definition.timeoutMs === 'number' ? definition.timeoutMs : ''}
                  number
                  help={t(
                    'pipelines.command.timeoutHelp',
                    'Defaults to 10,000 ms. Maximum 120,000 ms.'
                  )}
                  onChange={(value) => edit({ timeoutMs: canvasNumber(value) })}
                />
              </div>
            </CanvasDisclosure>
            <CanvasDisclosure label={t('pipelines.command.inputOptions', 'Input options')}>
              <CanvasChoice
                label={t('pipelines.command.stdin', 'Standard input')}
                value={jsonString(definition.input)}
                options={[
                  ['none', t('pipelines.command.stdinNone', 'None')],
                  ['stdin-json', t('pipelines.command.stdinJson', 'Bound inputs as JSON')]
                ]}
                disabled={disabled}
                help={t(
                  'pipelines.command.stdinHelp',
                  'Defaults to none. Choose JSON to pass bound stage inputs on stdin.'
                )}
                onChange={(input) => edit({ input })}
              />
            </CanvasDisclosure>
            <CanvasDisclosure label={t('pipelines.command.outputSettings', 'Result')}>
              <CanvasChoice
                label={t('pipelines.resultFormat', 'Result format')}
                value={kind}
                options={[
                  ['exit', t('pipelines.command.exit', 'Exit code')],
                  ['json', t('pipelines.command.stdout', 'JSON from stdout')],
                  ['artifact', t('pipelines.command.artifact', 'Workspace artifact')]
                ]}
                disabled={disabled}
                help={t(
                  'pipelines.command.resultHelp',
                  'Defaults to exit code. Capture a JSON object or a new workspace file when a later stage needs the result.'
                )}
                onChange={(format) => {
                  if (format === 'exit') {
                    editResult({ kind: 'exit' })
                  } else if (format === 'json') {
                    editResult({ kind: 'json', maxBytes: 32_768 })
                  } else {
                    editResult({ kind: 'artifact', path: '', maxBytes: 4 * 1024 * 1024 })
                  }
                }}
              />
              {kind === 'artifact' && (
                <CanvasTextField
                  label={t('pipelines.command.artifactPath', 'Workspace-relative artifact path')}
                  value={jsonString(result.path)}
                  code
                  onChange={(path) =>
                    editResult({ kind: 'artifact', path, maxBytes: Number(result.maxBytes) })
                  }
                />
              )}
              {(kind === 'json' || kind === 'artifact') && (
                <CanvasDisclosure label={t('pipelines.command.resultLimits', 'Result limits')}>
                  <CanvasTextField
                    label={t('pipelines.command.maxBytes', 'Maximum result bytes')}
                    value={typeof result.maxBytes === 'number' ? result.maxBytes : ''}
                    number
                    onChange={(value) => {
                      const maxBytes = canvasNumber(value)
                      if (typeof maxBytes === 'number') {
                        editResult(
                          kind === 'json'
                            ? { kind: 'json', maxBytes }
                            : { kind: 'artifact', path: jsonString(result.path), maxBytes }
                        )
                      }
                    }}
                  />
                </CanvasDisclosure>
              )}
            </CanvasDisclosure>
          </>
        )
      )}
    </fieldset>
  )
}
