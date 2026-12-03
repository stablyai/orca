import { useEffect, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { ComposerCardProps } from '@/hooks/useComposerState'
import { Button } from '@/components/ui/button'
import { useAppStore } from '@/store'
import type { PipelineStartSelection } from '../../../../shared/pipelines/pipeline-contracts'
import { useComposerWorkflowInputs } from './use-composer-workflow-inputs'
import type { WorkflowRunPin } from '../../../../shared/pipelines/v3/workflow-preview'
import { callPipelineRpc } from '../pipelines/pipeline-api'
import {
  readWorkflowRelease,
  readWorkflowReleases,
  type WorkflowRelease,
  type WorkflowReleasePage
} from '../pipelines/pipeline-workflow-catalog'
import {
  retiredChecksMessage,
  workflowLaunchReason
} from '../pipelines/workflow-publication-diagnostics'
import { PipelinePicker, pipelineChoiceKey, type PipelineChoice } from './PipelinePicker'
import { NewWorkspaceComposerNoteField } from './NewWorkspaceComposerNoteField'
import type { ComposerModalData } from './composer/composer-modal-data'

type Selection = PipelineStartSelection | WorkflowRunPin
type Catalog = {
  projectId: string
  profiles: PipelineChoice[]
  runtimeId: string
  releaseError?: string
  legacyError?: string
}
type ReleaseRead = {
  scope: string
  release?: WorkflowRelease
  error?: string
}

async function readPublished(projectId: string) {
  const first = await readWorkflowReleases(projectId)
  const releases = [...first.releases]
  let after: WorkflowReleasePage['next'] = first.next
  while (after) {
    const page = await readWorkflowReleases(projectId, first.runtimeId, after)
    if (page.runtimeId !== first.runtimeId) {
      throw new Error('pipeline_runtime_identity_changed')
    }
    releases.push(...page.releases)
    after = page.next
  }
  return { releases, runtimeId: first.runtimeId }
}

function reasonText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function useComposerPipeline(
  card: ComposerCardProps,
  { recovery, taskOrigin }: Pick<ComposerModalData, 'recovery' | 'taskOrigin'>,
  onOpenPage?: () => void
) {
  const t = useTranslate()
  const openPipelinesPage = useAppStore((state) => state.openPipelinesPage)
  const projectId = card.repoId
  const eligible =
    card.selectedRepoIsGit &&
    card.selectedRepoExecutionHostId === 'local' &&
    !card.selectedEphemeralVmRecipeId
  const [catalog, setCatalog] = useState<Catalog>()
  const [read, setRead] = useState<ReleaseRead>()
  const [selection, setSelection] = useState<Selection | undefined>(
    () => recovery?.workflow?.release ?? recovery?.pipeline
  )
  const [recoveryRuntimeId, setRecoveryRuntimeId] = useState(recovery?.workflow?.expectedRuntimeId)
  const [inputText, setInputText] = useState(() => recovery?.workflowInputText ?? '{}')
  const [editedTask, setEditedTask] = useState(recovery?.workflowTaskText)
  const linkedItem = card.linkedWorkItem
  const suggestedTask =
    taskOrigin && linkedItem
      ? [
          linkedItem.title.trim(),
          linkedItem.url === taskOrigin.url ? taskOrigin.description?.trim() : undefined,
          linkedItem.url.trim()
        ]
          .filter(Boolean)
          .join('\n\n')
      : ''
  const taskText = taskOrigin
    ? (editedTask ?? (card.note.trim() ? card.note : suggestedTask))
    : card.note
  const native = eligible && catalog?.projectId === projectId ? catalog : undefined
  const runtimeId = native?.runtimeId ?? ''
  const profiles = native?.profiles ?? []
  const selectedKey = selection ? pipelineChoiceKey(selection) : ''
  const chosen = profiles.find((row) => pipelineChoiceKey(row) === selectedKey)
  const recoveryRuntimeChanged = runtimeId && recoveryRuntimeId && runtimeId !== recoveryRuntimeId
  const selectedRelease = chosen && 'key' in chosen && !recoveryRuntimeChanged ? chosen : undefined
  const scope = selectedRelease && `${runtimeId}:${selectedKey}`
  const releaseRead = scope && read?.scope === scope ? read : undefined
  const release = releaseRead?.release
  const legacy = selection && !('key' in selection) ? selection : undefined

  useEffect(() => {
    if (!eligible || !projectId) {
      return
    }
    let current = true
    void Promise.allSettled([
      readPublished(projectId),
      callPipelineRpc<{ profiles: PipelineChoice[] }>('pipeline.profiles')
    ]).then(([published, legacyProfiles]) => {
      if (!current) {
        return
      }
      const workflows = published.status === 'fulfilled' ? published.value : undefined
      const plugins = legacyProfiles.status === 'fulfilled' ? legacyProfiles.value : undefined
      const sameRuntime = !workflows || !plugins || workflows.runtimeId === plugins.runtimeId
      setCatalog({
        projectId,
        profiles: [
          ...(workflows?.releases ?? []),
          ...(sameRuntime ? (plugins?.profiles ?? []) : [])
        ],
        runtimeId: workflows?.runtimeId ?? plugins?.runtimeId ?? '',
        releaseError: published.status === 'rejected' ? reasonText(published.reason) : undefined,
        legacyError: !sameRuntime
          ? 'pipeline_runtime_identity_changed'
          : legacyProfiles.status === 'rejected'
            ? reasonText(legacyProfiles.reason)
            : undefined
      })
    })
    return () => {
      current = false
    }
  }, [eligible, projectId])

  useEffect(() => {
    if (!selectedRelease || !runtimeId || !scope) {
      return
    }
    let current = true
    void readWorkflowRelease(selectedRelease, runtimeId, true)
      .then((result) => {
        if (
          result.runtimeId !== runtimeId ||
          pipelineChoiceKey(result) !== pipelineChoiceKey(selectedRelease)
        ) {
          throw new Error('pipeline_receipt_conflict')
        }
        if (current) {
          setRead({ scope, release: result })
        }
      })
      .catch((error: unknown) => {
        if (current) {
          setRead({ scope, error: reasonText(error) })
        }
      })
    return () => {
      current = false
    }
  }, [runtimeId, scope, selectedRelease])

  const { workflow, fields: inputFields } = useComposerWorkflowInputs({
    release,
    runtimeId,
    inputText,
    onInputChange: setInputText,
    taskText,
    onTaskChange: taskOrigin ? setEditedTask : card.onNoteChange,
    fromTasks: Boolean(taskOrigin),
    disabled: card.creating
  })
  const reason =
    releaseRead?.error ??
    (release?.workspaceCreate?.available === false ? release.workspaceCreate.reason : undefined)
  const [reasonCode, reasonStage] = reason?.split(' (') ?? []
  const releaseError =
    reasonCode === 'pipeline_check_stage_retired'
      ? retiredChecksMessage(t)
      : reasonCode === 'permission_denied'
        ? t(
            'workspaceComposer.workflow.ownerRequired',
            'The runtime owner must start this release.'
          )
        : reasonCode &&
          workflowLaunchReason(reasonCode, t) + (reasonStage ? ` (${reasonStage}` : '')
  const blocked = Boolean(
    selection && (!chosen || recoveryRuntimeChanged || (selectedRelease && !workflow))
  )
  const picker =
    projectId || selection ? (
      <div className="space-y-2">
        {(eligible || selection) && (
          <PipelinePicker
            profiles={profiles}
            selected={selectedKey}
            disabled={card.creating}
            onSelect={(key) => {
              const row = profiles.find((item) => pipelineChoiceKey(item) === key)
              setRead(undefined)
              setRecoveryRuntimeId(undefined)
              setInputText('{}')
              setSelection(
                !row
                  ? undefined
                  : 'key' in row
                    ? { key: row.key, digest: row.digest }
                    : { id: row.id, version: row.version, digest: row.digest }
              )
            }}
          />
        )}
        {taskOrigin && !selection && profiles.some((row) => 'key' in row) && (
          <p className="text-xs text-muted-foreground">
            {t(
              'workspaceComposer.workflow.taskRoute',
              'For agent work, choose a version that starts with an Agent and binds the task input.'
            )}
          </p>
        )}
        {eligible && (
          <Button
            variant="link"
            size="sm"
            disabled={card.creating}
            onClick={() => {
              onOpenPage?.()
              openPipelinesPage(projectId)
            }}
          >
            {t('pipelines.manage', 'Manage pipeline templates')}
          </Button>
        )}
        {!eligible && (
          <p className="text-xs text-muted-foreground">
            {t(
              'workspaceComposer.workflow.localGitRequired',
              'Task pipelines require a local Git worktree.'
            )}
          </p>
        )}
        {eligible && !native && (
          <p role="status" className="text-xs text-muted-foreground">
            {t('workspaceComposer.workflow.loadingReleases', 'Loading published releases…')}
          </p>
        )}
        {native && !native.releaseError && !profiles.some((row) => 'key' in row) && (
          <p className="text-xs text-muted-foreground">
            {t(
              'workspaceComposer.workflow.noReleases',
              'This project has no published pipeline releases.'
            )}
          </p>
        )}
        {native?.releaseError && (
          <p role="alert" className="text-xs text-destructive">
            {t(
              'workspaceComposer.workflow.releaseListFailed',
              'Published releases are unavailable. {{detail}}',
              { detail: native.releaseError }
            )}
          </p>
        )}
        {native?.legacyError && (
          <p role="alert" className="text-xs text-destructive">
            {t(
              'workspaceComposer.workflow.legacyListFailed',
              'Existing pipeline profiles are unavailable. {{detail}}',
              { detail: native.legacyError }
            )}
          </p>
        )}
        {recoveryRuntimeChanged && (
          <p role="alert" className="text-xs text-destructive">
            {t(
              'workspaceComposer.workflow.recoveryRuntimeChanged',
              'The original runtime is unavailable. Choose None to clear the original selection.'
            )}
          </p>
        )}
        {selection && native && !chosen && !recoveryRuntimeChanged && (
          <p role="alert" className="text-xs text-destructive">
            {legacy && 'engineVersion' in legacy
              ? t(
                  'pipelines.selectionRetired',
                  'This template version uses the retired workspace launch path. Clear the selection and start the published Command from Pipelines.'
                )
              : t(
                  'pipelines.selectionUnavailable',
                  'The selected version is unavailable for this project. Choose an enabled version or create without a pipeline.'
                )}
          </p>
        )}
        {selectedRelease && (
          <code
            className="block break-all font-mono text-2xs text-muted-foreground"
            aria-label={t('workspaceComposer.workflow.releaseDigest', 'Release digest')}
          >
            {selectedRelease.digest}
          </code>
        )}
        {selectedRelease && !releaseRead && (
          <p role="status" className="text-xs text-muted-foreground">
            {t('workspaceComposer.workflow.checkingRelease', 'Checking release compatibility…')}
          </p>
        )}
        {releaseError && (
          <p role="alert" className="text-xs text-destructive">
            {releaseError}
          </p>
        )}
        {legacy && (
          <NewWorkspaceComposerNoteField
            note={card.note}
            onNoteChange={card.onNoteChange}
            pipeline
          />
        )}
        {inputFields}
      </div>
    ) : undefined
  return {
    launchLabel: workflow
      ? t('workspaceComposer.workflow.createAndStart', 'Create worktree and start pipeline')
      : undefined,
    launchText: workflow
      ? t('workspaceComposer.workflow.createAndStartShort', 'Create and start pipeline')
      : undefined,
    picker,
    blocked,
    selected: Boolean(selection),
    selection: legacy,
    workflow,
    taskText: taskOrigin ? taskText : undefined,
    inputText,
    runtimeId
  }
}
