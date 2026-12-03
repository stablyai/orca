import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { PipelinePublicationStatus } from './PipelinePublicationStatus'
import { PipelineWorkflowPublish } from './PipelineWorkflowPublish'
import type { PipelineDiagnostic } from './pipeline-publication-diagnostics'
import type { WorkflowPreviewResult } from '../../../../shared/pipelines/v3/workflow-preview'

export function PipelineWorkflowPublication({
  busy,
  clean,
  canSave,
  canExport,
  canPreview,
  preview,
  issues,
  availability,
  requestIssue,
  failureKind,
  onSave,
  onExport,
  onValidate,
  onPublish,
  onReload,
  onSelect
}: {
  busy: boolean
  clean: boolean
  canSave: boolean
  canExport: boolean
  canPreview: boolean
  preview?: WorkflowPreviewResult
  issues: readonly PipelineDiagnostic[]
  availability: readonly PipelineDiagnostic[]
  requestIssue?: PipelineDiagnostic
  failureKind?: string
  onSave: () => void
  onExport: () => void
  onValidate: () => void
  onPublish: () => void
  onReload?: () => void
  onSelect: (issue: PipelineDiagnostic) => void
}) {
  const t = useTranslate()
  const publicationHint = issues.length
    ? t(
        'pipelines.publishStatus.fixDraft',
        'Resolve the draft issues below before validating and publishing.'
      )
    : !clean
      ? t('pipelines.publishStatus.saveFirst', 'Save the draft before validating and publishing.')
      : failureKind === 'publish'
        ? t(
            'pipelines.publishStatus.publishFailed',
            'Publication failed. Review the message below before retrying.'
          )
        : failureKind === 'preview'
          ? t(
              'pipelines.publishStatus.previewFailed',
              'Validation could not finish. Review the message below and validate again.'
            )
          : preview
            ? t(
                'pipelines.publishStatus.publishNext',
                'Review the preview, then publish this saved revision.'
              )
            : t(
                'pipelines.publishStatus.previewNext',
                'Validate and preview the saved draft to make Publish version available.'
              )

  return (
    <PipelinePublicationStatus
      hint={publicationHint}
      issues={requestIssue?.selection ? [...issues, requestIssue] : issues}
      availability={availability}
      error={requestIssue?.selection ? undefined : requestIssue?.message}
      onSelect={onSelect}
    >
      <Button
        variant={canSave ? 'default' : 'secondary'}
        disabled={busy || !canSave}
        onClick={onSave}
      >
        {t('pipelines.saveDraft', 'Save draft')}
      </Button>
      <Button variant="outline" disabled={busy || !canExport} onClick={onExport}>
        {t('pipelines.workflow.export', 'Download JSON')}
      </Button>
      <Button
        variant={canPreview && !preview ? 'default' : 'outline'}
        disabled={busy || !canPreview}
        onClick={onValidate}
      >
        {preview
          ? t('pipelines.publishStatus.validateAgain', 'Validate again')
          : t('pipelines.workflow.validatePreview', 'Validate and preview')}
      </Button>
      {preview && (
        <PipelineWorkflowPublish
          busy={busy}
          error={failureKind === 'publish' ? (requestIssue?.message ?? '') : ''}
          canPublish={canPreview}
          preview={preview}
          onPublish={onPublish}
        />
      )}
      {onReload && (
        <Button variant="outline" disabled={busy} onClick={onReload}>
          {t('pipelines.publishStatus.reloadDraft', 'Reload saved draft')}
        </Button>
      )}
    </PipelinePublicationStatus>
  )
}
