import { useContext, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { PipelineJsonObject } from '../../../../shared/pipelines/v3/canonical-json'
import {
  commandScriptEditLimit,
  type CommandFilePin,
  type CommandPreparationInput
} from '../../../../shared/pipelines/v3/workflow-command-preparation'
import { CanvasDisclosure, CanvasTextField } from './PipelineCanvasFields'
import { PipelineCommandWorkspace } from './pipeline-command-workspace'
import {
  PipelineCommandScriptPreview,
  PipelineCommandWorkspaceField,
  preparationReason,
  usePinnedCommandScript,
  type CommandScript
} from './PipelineCommandScriptPreview'
import { PipelineScriptEditor } from './PipelineScriptEditor'
import { jsonString } from './workflow-canvas-document'
import { workflowLaunchReason } from './workflow-publication-diagnostics'

type FileKind = 'program' | 'script'
type Outcome = {
  workspaceId: string
  error?: string
  pin?: CommandFilePin
  script?: CommandScript
}

export function PipelineCommandFileFields({
  document,
  program,
  script,
  draftScript,
  programHint,
  argumentsField,
  disabled,
  onEdit,
  onEditScript
}: {
  document: PipelineJsonObject
  program: PipelineJsonObject
  script: PipelineJsonObject | undefined
  draftScript?: string
  programHint?: string
  argumentsField: ReactNode
  disabled?: boolean
  onEdit: (kind: FileKind, pin: CommandFilePin, prepared?: true) => void
  onEditScript: (text: string) => void
}) {
  const t = useTranslate()
  const scope = useContext(PipelineCommandWorkspace)
  const workspace = scope?.workspace
  const workspaceId = workspace?.instanceId
  const [outcomes, setOutcomes] = useState<Partial<Record<FileKind, Outcome>>>({})
  const [pending, setPending] = useState<FileKind>()
  const active = useRef(false)
  const latest = useRef<{ document: PipelineJsonObject; workspaceId?: string; disabled?: boolean }>(
    undefined
  )
  useLayoutEffect(() => {
    latest.current = { document, workspaceId, disabled }
    return () => {
      latest.current = undefined
    }
  }, [document, workspaceId, disabled])

  function outcome(kind: FileKind) {
    const result = outcomes[kind]
    return result?.workspaceId === workspaceId ? result : undefined
  }

  const programPin = { path: jsonString(program.path), sha256: jsonString(program.sha256) }
  const scriptPin = { path: jsonString(script?.path), sha256: jsonString(script?.sha256) }
  const preparedScript = outcome('script')?.script
  const read = usePinnedCommandScript(script && scriptPin, preparedScript)
  const programOutcome = outcome('program')
  const pinnedProgram =
    programOutcome?.pin?.path === programPin.path && programOutcome.pin.sha256 === programPin.sha256

  function edit(kind: FileKind, pin: CommandFilePin) {
    setOutcomes((previous) => ({ ...previous, [kind]: undefined }))
    onEdit(kind, pin)
  }

  async function prepare(action: CommandPreparationInput['action']) {
    if (!scope || !workspace || disabled || active.current) {
      return t(
        'pipelines.command.selectPreparationWorkspace',
        'Select a workspace to prepare Command files.'
      )
    }
    active.current = true
    const kind = action.kind === 'program' ? 'program' : 'script'
    const record = (result: Omit<Outcome, 'workspaceId'>) => {
      setOutcomes((previous) => ({
        ...previous,
        [kind]: { workspaceId: workspace.instanceId, ...result }
      }))
    }
    const fail = (error: string) => {
      record({ error, script: kind === 'script' ? preparedScript : undefined })
      return error
    }
    setPending(kind)
    return window.api.pipelineOwner
      .prepareCommandFile({
        action,
        projectId: scope.projectId,
        expectedRuntimeId: scope.expectedRuntimeId,
        workspaceId: workspace.id,
        workspaceInstanceId: workspace.instanceId
      })
      .then((result) => {
        if (result.kind === 'failed') {
          return fail(
            kind === 'program' && result.reason === 'pipeline_command_file_invalid'
              ? workflowLaunchReason('pipeline_command_program_unavailable', t)
              : preparationReason(result.reason, t)
          )
        }
        if (result.kind === 'canceled') {
          return undefined
        }
        if (
          latest.current?.document !== document ||
          latest.current.workspaceId !== workspaceId ||
          latest.current.disabled
        ) {
          return fail(
            t(
              'pipelines.command.preparationDraftChanged',
              'The draft changed. Review the file and pin it again.'
            )
          )
        }
        onEdit(kind, result.pin, true)
        record({ pin: result.pin, script: result.kind === 'script' ? result : undefined })
        return undefined
      })
      .catch(() => {
        return fail(
          t(
            'pipelines.command.preparationFailed',
            'Orca could not prepare the selected file. Try again.'
          )
        )
      })
      .finally(() => {
        active.current = false
        setPending(undefined)
      })
  }

  function status(kind: FileKind) {
    const error = outcome(kind)?.error
    return (
      <>
        {error && (
          <p role="alert" className="break-words text-xs text-destructive">
            {error}
          </p>
        )}
        {(pending === kind || (kind === 'program' && pinnedProgram)) && (
          <p role="status" className="text-xs text-muted-foreground">
            {pending === kind
              ? t('pipelines.command.preparingFile', 'Preparing file…')
              : t('pipelines.command.filePinned', 'SHA-256 pinned in this draft.')}
          </p>
        )}
      </>
    )
  }

  return (
    <fieldset disabled={Boolean(disabled || pending)} className="min-w-0 space-y-3">
      <section className="space-y-2">
        <CanvasTextField
          label={t('pipelines.command.program', 'Executable path')}
          value={programPin.path}
          code
          required
          invalid={Boolean(programOutcome?.error)}
          help={
            programHint
              ? t(
                  'pipelines.command.programHint',
                  'Suggested executable: {{program}}. Select its installed file.',
                  { program: programHint }
                )
              : t(
                  'pipelines.command.executableHelp',
                  'Required. Choose an installed executable that can run from a copy, such as a self-contained Node binary for JavaScript.'
                )
          }
          onChange={(path) => edit('program', { path, sha256: '' })}
        />
        {status('program')}
        {argumentsField}
        {script && (
          <CanvasTextField
            label={t('pipelines.command.draftScript', 'Script draft')}
            value={draftScript ?? ''}
            code
            multiline
            maxLength={commandScriptEditLimit}
            help={t(
              'pipelines.command.draftScriptHelp',
              'Write a draft here or pin an existing workspace script.'
            )}
            onChange={onEditScript}
          />
        )}
        {scope && (
          <>
            <PipelineCommandWorkspaceField disabled={Boolean(disabled || pending)} />
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={!workspace}
                onClick={() => void prepare({ kind: 'program' })}
              >
                {t('pipelines.command.chooseExecutable', 'Choose executable…')}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={!workspace || !programPin.path}
                onClick={() => void prepare({ kind: 'program', path: programPin.path })}
              >
                {t('pipelines.command.pinExecutable', 'Pin executable')}
              </Button>
            </div>
          </>
        )}
      </section>
      {script && (
        <section className="space-y-2">
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={!workspace}
              onClick={() => void prepare({ kind: 'script' })}
            >
              {t('pipelines.command.chooseExistingScript', 'Choose existing script…')}
            </Button>
            {workspace && (
              <PipelineScriptEditor
                key={JSON.stringify([workspaceId, draftScript])}
                workspacePath={workspace.path}
                draft={draftScript || undefined}
                disabled={Boolean(disabled || pending)}
                onWrite={(path, text) => prepare({ kind: 'writeScript', path, text })}
              />
            )}
          </div>
          <CanvasTextField
            label={t('pipelines.command.script', 'Workspace-relative script path')}
            value={scriptPin.path}
            code
            required
            onChange={(path) => edit('script', { path, sha256: '' })}
          />
          {status('script')}
          {scope && (
            <Button
              size="sm"
              variant="ghost"
              disabled={!workspace || !scriptPin.path}
              onClick={() => void prepare({ kind: 'script', path: scriptPin.path })}
            >
              {t('pipelines.command.pinScript', 'Pin script')}
            </Button>
          )}
          <PipelineCommandScriptPreview
            pin={scriptPin}
            read={read}
            stale={Boolean(outcome('script')?.error)}
            onRefresh={() => {
              setOutcomes((previous) => ({ ...previous, script: undefined }))
              read.refresh?.()
            }}
          />
          {workspace &&
            read.script &&
            (read.script.text.length <= commandScriptEditLimit ? (
              <PipelineScriptEditor
                key={JSON.stringify([workspaceId, scriptPin.path, scriptPin.sha256])}
                workspacePath={workspace.path}
                existing={{ path: scriptPin.path, text: read.script.text }}
                disabled={Boolean(disabled || pending)}
                onWrite={(path, text) =>
                  prepare({ kind: 'updateScript', path, text, sha256: scriptPin.sha256 })
                }
              />
            ) : (
              <p className="text-xs text-muted-foreground">
                {t(
                  'pipelines.command.scriptEditLimit',
                  'Edit scripts over 16,000 characters in your workspace editor, then pin the file again.'
                )}
              </p>
            ))}
        </section>
      )}
      <CanvasDisclosure label={t('pipelines.command.filePins', 'File pins (SHA-256)')}>
        <CanvasTextField
          label={t('pipelines.command.programHash', 'Executable SHA-256')}
          value={programPin.sha256}
          maxLength={64}
          code
          onChange={(sha256) => edit('program', { ...programPin, sha256 })}
        />
        {script && (
          <CanvasTextField
            label={t('pipelines.command.scriptHash', 'Script SHA-256')}
            value={scriptPin.sha256}
            maxLength={64}
            code
            onChange={(sha256) => edit('script', { ...scriptPin, sha256 })}
          />
        )}
      </CanvasDisclosure>
    </fieldset>
  )
}
