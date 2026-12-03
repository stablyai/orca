import { useContext, useEffect, useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { useTranslate } from '@/i18n/use-translate'
import { WorkflowReleaseKey } from '../../../../shared/pipelines/v3/workflow-contract'
import type { WorkflowCommandDefinition } from '../../../../shared/pipelines/v3/workflow-command-definition'
import type { PipelineJsonObject } from '../../../../shared/pipelines/v3/canonical-json'
import { readWorkflowRelease } from './pipeline-workflow-catalog'
import type {
  CommandFilePin,
  CommandPreparationResult
} from '../../../../shared/pipelines/v3/workflow-command-preparation'
import { CanvasChoice } from './PipelineCanvasFields'
import { PipelineCommandWorkspace } from './pipeline-command-workspace'
import { workflowLaunchReason } from './workflow-publication-diagnostics'

export type CommandScript = Extract<CommandPreparationResult, { kind: 'script' }>

export function preparationReason(reason: string, t: ReturnType<typeof useTranslate>) {
  switch (reason) {
    case 'pipeline_workspace_instance_changed':
    case 'pipeline_runtime_identity_changed':
    case 'pipeline_command_workspace_changed':
      return t(
        'pipelines.command.preparationScopeChanged',
        'The workspace or runtime changed. Select the workspace again.'
      )
    case 'pipeline_command_workspace_path':
      return t(
        'pipelines.command.workspaceFilePathGuard',
        'Use a path inside the workspace with an existing parent directory and no symlinks.'
      )
    case 'pipeline_command_script_exists':
      return t(
        'pipelines.command.scriptExists',
        'A file or folder already exists at this path. Choose a new path.'
      )
    case 'pipeline_command_script_unavailable':
      return t(
        'pipelines.command.scriptUnavailable',
        'The selected script could not be read in this workspace.'
      )
    case 'pipeline_command_file_invalid':
      return t(
        'pipelines.command.scriptInvalid',
        'Use a regular script file up to 1 MiB. Saving edits also requires a file with a single link.'
      )
    case 'pipeline_command_script_binary':
      return t('pipelines.command.scriptBinary', 'The script must be readable UTF-8 text.')
    case 'pipeline_command_script_write_failed':
      return t(
        'pipelines.command.scriptSaveFailed',
        'Orca could not save the script. Check the path and file or directory permissions.'
      )
    case 'pipeline_command_script_changed':
    case 'pipeline_command_file_changed':
      return t(
        'pipelines.command.scriptWorkspaceConflict',
        'The file differs from the expected SHA-256. Review the latest file before pinning it again.'
      )
    default:
      return workflowLaunchReason(reason, t)
  }
}

export function PipelineCommandWorkspaceField({
  disabled,
  readOnly = false
}: {
  disabled?: boolean
  readOnly?: boolean
}) {
  const t = useTranslate()
  const scope = useContext(PipelineCommandWorkspace)
  if (!scope?.targets.length) {
    return (
      <p className="text-xs text-muted-foreground">
        {t(
          'pipelines.command.preparationLocalOwnerOnly',
          'Command file access requires the desktop owner and a managed local Git workspace on Apple silicon.'
        )}
      </p>
    )
  }
  return (
    <CanvasChoice
      label={t('pipelines.command.preparationWorkspace', 'Command preparation workspace')}
      value={scope.workspace?.instanceId ?? ''}
      options={scope.targets.map(({ instanceId, path, displayName }) => [
        instanceId,
        `${displayName || path} · ${path}`
      ])}
      placeholder={t('pipelines.canvas.pickWorkspace', 'Choose a workspace')}
      disabled={disabled}
      help={
        readOnly
          ? t(
              'pipelines.command.previewWorkspaceHelp',
              'Choose a workspace to check its file against the published pin.'
            )
          : t(
              'pipelines.command.preparationWorkspaceHelp',
              'Choose a managed local Git workspace to read and save script files.'
            )
      }
      onChange={scope.selectWorkspace}
    />
  )
}

type ScriptRead = { key: string; script: CommandScript } | { key: string; reason: string }

export function usePinnedCommandScript(pin?: CommandFilePin, prepared?: CommandScript) {
  const scope = useContext(PipelineCommandWorkspace)
  const workspaceId = scope?.workspace?.id
  const workspaceInstanceId = scope?.workspace?.instanceId
  const projectId = scope?.projectId
  const expectedRuntimeId = scope?.expectedRuntimeId
  const path = pin?.path
  const sha256 = pin?.sha256
  const [revision, setRevision] = useState(0)
  const [read, setRead] = useState<ScriptRead>()
  const key =
    path &&
    sha256 &&
    /^[a-f0-9]{64}$/.test(sha256) &&
    workspaceId &&
    workspaceInstanceId &&
    projectId &&
    expectedRuntimeId
      ? JSON.stringify([
          projectId,
          expectedRuntimeId,
          workspaceId,
          workspaceInstanceId,
          path,
          sha256,
          revision
        ])
      : undefined
  const matchesPrepared =
    prepared?.pin.path === path && prepared?.pin.sha256 === sha256 ? prepared : undefined

  useEffect(() => {
    if (
      !key ||
      !projectId ||
      !expectedRuntimeId ||
      !workspaceId ||
      !workspaceInstanceId ||
      !path ||
      !sha256 ||
      matchesPrepared
    ) {
      return
    }
    let current = true
    void window.api.pipelineOwner
      .prepareCommandFile({
        projectId,
        expectedRuntimeId,
        workspaceId,
        workspaceInstanceId,
        action: { kind: 'readScript', path, sha256 }
      })
      .then(
        (result) => {
          if (current) {
            setRead(
              result.kind === 'script'
                ? { key, script: result }
                : {
                    key,
                    reason:
                      result.kind === 'failed'
                        ? result.reason
                        : 'pipeline_command_script_unavailable'
                  }
            )
          }
        },
        () => {
          if (current) {
            setRead({ key, reason: 'pipeline_command_script_unavailable' })
          }
        }
      )
    return () => {
      current = false
    }
  }, [
    key,
    matchesPrepared,
    projectId,
    expectedRuntimeId,
    workspaceId,
    workspaceInstanceId,
    path,
    sha256
  ])

  const status = key && read?.key === key ? read : undefined
  return {
    script: matchesPrepared ?? (status && 'script' in status ? status.script : undefined),
    error: status && 'reason' in status ? status.reason : undefined,
    pending: Boolean(key && !matchesPrepared && !status),
    refresh: key ? () => setRevision((value) => value + 1) : undefined
  }
}

export function PipelineCommandScriptPreview({
  pin,
  read,
  published = false,
  stale = false,
  onRefresh
}: {
  pin: CommandFilePin
  read: ReturnType<typeof usePinnedCommandScript>
  published?: boolean
  stale?: boolean
  onRefresh?: () => void
}) {
  const t = useTranslate()
  const id = useId()
  if (!pin.path) {
    return null
  }
  return (
    <div className="space-y-2">
      {published && <p className="break-all font-mono text-xs">{pin.path}</p>}
      {read.error && (
        <p role="alert" className="text-xs text-destructive">
          {read.error === 'pipeline_command_script_changed' && published
            ? workflowLaunchReason(read.error, t)
            : preparationReason(read.error, t)}
        </p>
      )}
      {read.pending && (
        <p role="status" className="text-xs text-muted-foreground">
          {t('pipelines.command.readingScript', 'Checking script pin…')}
        </p>
      )}
      {read.script && (
        <div className="space-y-1">
          <Label htmlFor={id}>{t('pipelines.command.scriptText', 'Script text')}</Label>
          <Textarea id={id} readOnly variant="code" rows={6} value={read.script.text} />
          <p role="status" className="text-xs text-muted-foreground">
            {stale
              ? t('pipelines.command.scriptLastRead', 'Showing the last text read from this file.')
              : published
                ? t(
                    'pipelines.command.scriptMatchesRelease',
                    'Workspace file matches the published SHA-256.'
                  )
                : t(
                    'pipelines.command.scriptMatchesDraft',
                    'Workspace file matches the SHA-256 in this draft.'
                  )}
          </p>
        </div>
      )}
      {read.refresh && (
        <Button
          size="sm"
          variant="ghost"
          disabled={read.pending}
          onClick={onRefresh ?? read.refresh}
        >
          {t('pipelines.command.refreshScript', 'Refresh script text')}
        </Button>
      )}
    </div>
  )
}

export function PipelinePublishedScript({ pin }: { pin?: CommandFilePin }) {
  const t = useTranslate()
  const read = usePinnedCommandScript(pin)
  return pin ? (
    <>
      <PipelineCommandWorkspaceField readOnly />
      <PipelineCommandScriptPreview pin={pin} read={read} published />
    </>
  ) : (
    <p className="text-xs text-muted-foreground">
      {t(
        'pipelines.command.publishedNoScript',
        'This published Command uses the executable directly.'
      )}
    </p>
  )
}

export function PinnedReleaseScript({
  releaseKey,
  digest,
  stageId,
  runtimeId
}: {
  releaseKey: PipelineJsonObject
  digest: string
  stageId: string
  runtimeId: string
}) {
  const t = useTranslate()
  const key = JSON.stringify(releaseKey)
  const [resolved, setResolved] = useState<{ definition?: WorkflowCommandDefinition }>()
  useEffect(() => {
    const parsed = WorkflowReleaseKey.safeParse(JSON.parse(key))
    if (!parsed.success) {
      return
    }
    let current = true
    void readWorkflowRelease({ key: parsed.data, digest }, runtimeId).then(
      (release) => {
        if (current) {
          setResolved({ definition: release.commands?.[stageId]?.definition })
        }
      },
      () => {
        if (current) {
          setResolved({})
        }
      }
    )
    return () => {
      current = false
    }
  }, [key, digest, runtimeId, stageId])

  if (resolved?.definition) {
    return <PipelinePublishedScript pin={resolved.definition.script} />
  }
  return (
    <p role="status" className="text-xs text-muted-foreground">
      {resolved || !WorkflowReleaseKey.safeParse(releaseKey).success
        ? t(
            'pipelines.command.releaseReadFailed',
            'The exact published Command could not be loaded.'
          )
        : t('pipelines.command.loadingExactRelease', 'Loading the exact published Command…')}
    </p>
  )
}
