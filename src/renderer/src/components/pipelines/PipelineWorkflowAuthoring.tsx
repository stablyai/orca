// @protected-copy
import { useId, useRef, useState } from 'react'
import { Code2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { useTranslate } from '@/i18n/use-translate'
import { PIPELINE_JSON_CODEC } from '../../../../shared/pipelines/v3/canonical-json'
import { decodeWorkflowDraftDocument } from '../../../../shared/pipelines/v3/workflow-compiler'
import { workflowId } from '../../../../shared/pipelines/v3/workflow-contract'
import { WORKFLOW_COMMAND_CAPABILITY } from '../../../../shared/pipelines/v3/workflow-command-profile'
import type { WorkflowAuthoringResult } from '../../../../shared/pipelines/v3/workflow-authoring-contract'
import type {
  WorkflowPreviewResult,
  WorkflowPublishReceipt
} from '../../../../shared/pipelines/v3/workflow-preview'
import { callPipelineRpc } from './pipeline-api'
import { PipelineWorkflowPublication } from './PipelineWorkflowPublication'
import { PipelineWorkflowPreview } from './PipelineWorkflowPreview'
import type { PipelineDiagnostic } from './pipeline-publication-diagnostics'
import {
  workflowDraftDiagnostics,
  workflowLaunchDiagnostics,
  workflowRequestDiagnostic
} from './workflow-publication-diagnostics'
import { workflowFallbackWarnings } from './workflow-composition-diagnostics'
import { PipelineWorkflowCanvas, type WorkflowCanvasNavigation } from './PipelineWorkflowCanvas'
import {
  PipelineWorkflowDraftSource,
  type WorkflowDraftSourceKind
} from './PipelineWorkflowDraftSource'
import {
  PipelineWorkflowDraftToolbar,
  PipelineWorkflowSurfaceTabs,
  type DraftView
} from './PipelineWorkflowDraftToolbar'
import {
  useWorkflowDraft,
  useWorkflowRequest,
  workflowCapability,
  type WorkflowAuthoringRuntime,
  type WorkflowDraftResult
} from './use-workflow-authoring'
import { jsonString } from './workflow-canvas-document'
import { PipelineWorkflowRelease } from './PipelineWorkflowRelease'
import { PipelineWorkflowProposals } from './PipelineWorkflowProposals'
import { PipelineWorkflowRefinement } from './PipelineWorkflowRefinement'
import type { WorkflowGeneratorChoice } from './PipelineWorkflowAiSource'
import type { WorkflowRefinementInput } from '../../../../shared/pipelines/v3/workflow-refinement-contract'
import { newWorkflowProposalDraft } from './workflow-command-document'
import { PipelineCommandWorkspace, useCommandWorkspace } from './pipeline-command-workspace'

type Published = {
  receipt: WorkflowPublishReceipt
  preview: WorkflowPreviewResult
  available: boolean
}

export function PipelineWorkflowAuthoring({
  projectId,
  runtime,
  initial,
  source = 'manual'
}: {
  projectId: string
  runtime: WorkflowAuthoringRuntime
  initial?: WorkflowDraftResult
  source?: WorkflowDraftSourceKind
}) {
  const t = useTranslate()
  const id = useId()
  const canvasNavigation = useRef<WorkflowCanvasNavigation>(null)
  const jsonEditor = useRef<HTMLTextAreaElement>(null)
  const document = useWorkflowDraft(initial)
  const request = useWorkflowRequest()
  const { busy, failure, perform, requestId } = request
  const [view, setView] = useState<DraftView>('canvas')
  const [surface, setSurface] = useState<'draft' | 'execution'>('draft')
  const [sourceOpen, setSourceOpen] = useState(!initial)
  const [preview, setPreview] = useState<WorkflowPreviewResult>()
  const [published, setPublished] = useState<Published>()
  const [choice, setChoice] = useState<WorkflowGeneratorChoice>({
    agent: '',
    model: '',
    effort: ''
  })
  const [refinement, setRefinement] = useState<WorkflowRefinementInput['target']>()
  const [generation, setGeneration] = useState<
    Pick<WorkflowAuthoringResult, 'author' | 'diagnostics'> & { draftId: string }
  >()
  const scope = { projectId, expectedRuntimeId: runtime.runtimeId }

  function showExecution() {
    setSurface('execution')
    window.document
      .getElementById(`${id}-heading`)
      ?.parentElement?.scrollIntoView({ block: 'start' })
  }

  const draftId = jsonString(document.canvas?.document.draftId)
  const revision = document.canvas?.document.draftRevision
  const editable = document.canvas?.document.projectId === projectId
  const validDraft = document.draft?.projectId === projectId ? document.draft : undefined
  const canSave = document.draftDocument?.projectId === projectId && !document.clean
  const releaseProfile =
    runtime.compilerProfiles?.find(({ id }) => id === published?.receipt.preview.compilerProfile) ??
    runtime.compilerProfile
  const commandAvailable =
    runtime.host === 'local' && runtime.execution?.[WORKFLOW_COMMAND_CAPABILITY] === 1
  const workspace = useCommandWorkspace(scope, draftId, commandAvailable, () =>
    setPreview(undefined)
  )
  const capability =
    validDraft && workflowCapability(runtime, validDraft.plan, validDraft.compilerProfile)
  const nodes = document.graph?.nodes ?? []
  const issues = workflowDraftDiagnostics(document, Boolean(document.canvas) && !editable, t)
  const canPreview = document.clean && issues.length === 0
  const requestIssue = failure && workflowRequestDiagnostic(failure.message, nodes, t)
  const publicationIssues = requestIssue?.selection ? [...issues, requestIssue] : issues
  const availability = [
    ...workflowLaunchDiagnostics(preview, nodes, capability, t),
    ...(!capability ? workflowFallbackWarnings(preview, nodes, t) : [])
  ]
  const executable =
    !capability && preview?.stages.every(({ state }) => state === 'available') === true

  function publish(preview: WorkflowPreviewResult) {
    void perform('publish', async () => {
      const receipt = await window.api.pipelineOwner.publishWorkflow({
        ...scope,
        requestId: requestId(`publish:${preview.previewId}`),
        previewId: preview.previewId
      })
      setPublished({
        receipt,
        preview,
        available: executable && receipt.preview.compiledDigest === preview.receipt.compiledDigest
      })
      setPreview(undefined)
      showExecution()
    })
  }

  function edit(text: string) {
    document.edit(text)
    request.clearFailure()
    setPreview(undefined)
  }

  function openJson() {
    setView('json')
    requestAnimationFrame(() => jsonEditor.current?.focus())
  }

  function selectDiagnostic(issue: PipelineDiagnostic) {
    if (issue.selection && document.canvas) {
      setView((current) => (current === 'json' ? 'canvas' : current))
      canvasNavigation.current?.selectDiagnostic(issue)
    } else {
      openJson()
    }
  }

  function openStage(stageId: string) {
    setView((current) => (current === 'json' ? 'canvas' : current))
    canvasNavigation.current?.selectStage(stageId)
  }

  function save() {
    void perform('save', async () => {
      const draft = decodeWorkflowDraftDocument(document.text)
      const expectedRevision = document.saved?.draft.draftRevision ?? 0
      document.remember(
        await callPipelineRpc<WorkflowDraftResult>('pipeline.v3.template.save', {
          ...scope,
          requestId: requestId(`save:${expectedRevision}:${document.text}`),
          expectedRevision,
          document: { codec: PIPELINE_JSON_CODEC, jsonText: document.text }
        }),
        draft
      )
      setPreview(undefined)
    })
  }

  function validate() {
    const saved = document.saved
    if (saved) {
      void perform('preview', async () => {
        setPreview(
          await callPipelineRpc<WorkflowPreviewResult>('pipeline.v3.template.preview', {
            ...scope,
            draftId: saved.draft.draftId,
            expectedRevision: saved.draft.draftRevision,
            workspace: saved.draft.commands && workspace?.previewWorkspace
          })
        )
      })
    }
  }

  function reloadSavedDraft() {
    if (!document.clean || !document.saved) {
      return
    }
    const saved = document.saved.draft
    void perform('reload', async () => {
      document.remember(
        await callPipelineRpc<WorkflowDraftResult>('pipeline.v3.template.load', {
          ...scope,
          draftId: saved.draftId
        }),
        saved
      )
      setPreview(undefined)
    })
  }

  function exportJson() {
    const url = URL.createObjectURL(new Blob([document.text], { type: 'application/json' }))
    const link = window.document.createElement('a')
    link.href = url
    link.download = `${workflowId.safeParse(draftId).success ? draftId : 'workflow'}.json`
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  return (
    <section className="space-y-4" aria-labelledby={`${id}-heading`}>
      <h2 id={`${id}-heading`} className="sr-only">
        {t('pipelines.workflow.authoring', 'Parameterized workflow')}
      </h2>
      {published && (
        <PipelineWorkflowSurfaceTabs
          surface={surface}
          onEdit={() => setSurface('draft')}
          onRun={showExecution}
        />
      )}
      <div hidden={surface !== 'draft'} className="space-y-4">
        {(!document.text || sourceOpen) && (
          <PipelineWorkflowDraftSource
            projectId={projectId}
            runtimeId={runtime.runtimeId}
            source={source}
            request={request}
            open={sourceOpen}
            onToggle={setSourceOpen}
            choice={choice}
            onChoice={setChoice}
            onOpen={(text) => {
              edit(text)
              setGeneration(undefined)
              setRefinement(undefined)
              setSourceOpen(false)
            }}
            onGenerated={(result, draftId, releaseId) => {
              setGeneration({ draftId, author: result.author, diagnostics: result.diagnostics })
              setRefinement(undefined)
              edit(
                result.status === 'draft'
                  ? result.jsonText
                  : newWorkflowProposalDraft(projectId, draftId, releaseId, result.authoring)
              )
              setSourceOpen(false)
              setView('canvas')
            }}
          />
        )}
        {!document.text && view !== 'json' && (
          <Button
            size="sm"
            variant="outline"
            disabled={Boolean(busy)}
            onClick={() => {
              setSourceOpen(false)
              openJson()
            }}
          >
            <Code2 /> {t('pipelines.canvas.pasteJson', 'Paste JSON')}
          </Button>
        )}
        {document.text || document.canUndo || document.canRedo || view === 'json' ? (
          <>
            <PipelineWorkflowDraftToolbar
              draftId={draftId}
              revision={typeof revision === 'number' ? revision : undefined}
              clean={document.clean}
              busy={Boolean(busy)}
              canUndo={document.canUndo}
              canRedo={document.canRedo}
              view={view}
              onView={setView}
              onTravel={(direction) => {
                document.travel(direction)
                request.clearFailure()
                setPreview(undefined)
              }}
            />
            <PipelineWorkflowPublication
              busy={Boolean(busy)}
              clean={document.clean}
              canSave={canSave}
              canExport={document.document !== undefined}
              canPreview={canPreview}
              preview={preview}
              issues={issues}
              requestIssue={requestIssue}
              failureKind={failure?.kind}
              availability={availability}
              onSave={save}
              onExport={exportJson}
              onValidate={validate}
              onPublish={() => preview && publish(preview)}
              onReload={
                document.clean && failure?.message === 'pipeline_draft_revision_conflict'
                  ? reloadSavedDraft
                  : undefined
              }
              onSelect={selectDiagnostic}
            />
            {refinement && document.canvas && editable && (
              <PipelineWorkflowRefinement
                key={JSON.stringify([draftId, refinement.kind, refinement.id])}
                canvas={document.canvas}
                text={document.text}
                runtimeId={runtime.runtimeId}
                target={refinement}
                choice={choice}
                onChoice={setChoice}
                onChange={edit}
                onClose={() => setRefinement(undefined)}
                disabled={Boolean(busy)}
              />
            )}
            {document.canvas && document.canvas.document.authoring && (
              <PipelineWorkflowProposals
                canvas={document.canvas}
                generation={generation?.draftId === draftId ? generation : undefined}
                commandAvailable={commandAvailable}
                disabled={Boolean(busy) || !editable}
                onChange={edit}
                onOpenStage={openStage}
                onRefine={(target) => setRefinement({ kind: 'proposal', id: target })}
              />
            )}
            {document.canvas && document.graph && (
              <div hidden={view === 'json'}>
                <PipelineCommandWorkspace.Provider value={workspace}>
                  <PipelineWorkflowCanvas
                    ref={canvasNavigation}
                    canvas={document.canvas}
                    graph={document.graph}
                    mode={view === 'form' ? 'form' : 'canvas'}
                    profiles={runtime.compilerProfiles ?? [runtime.compilerProfile]}
                    disabled={Boolean(busy) || !editable}
                    issues={publicationIssues}
                    availability={availability}
                    runtimeId={runtime.runtimeId}
                    commandAvailable={commandAvailable}
                    onEditJson={openJson}
                    onRefine={(target) => setRefinement({ kind: 'stage', id: target })}
                    onChange={edit}
                  />
                </PipelineCommandWorkspace.Provider>
              </div>
            )}
            {(view === 'json' || !document.canvas) && (
              <div className="space-y-1">
                <Label htmlFor={`${id}-json`}>
                  {t('pipelines.workflow.draftJson', 'Draft JSON')}
                </Label>
                <Textarea
                  ref={jsonEditor}
                  id={`${id}-json`}
                  variant="code"
                  rows={12}
                  value={document.text}
                  disabled={Boolean(busy)}
                  aria-invalid={issues.length > 0}
                  onChange={(event) => edit(event.target.value)}
                />
              </div>
            )}
            {preview && <PipelineWorkflowPreview preview={preview} />}
          </>
        ) : (
          failure && (
            <p role="alert" className="break-words text-sm text-destructive">
              {failure.message}
            </p>
          )
        )}
      </div>
      {published && (
        <div hidden={surface !== 'execution'}>
          <PipelineWorkflowRelease
            key={published.receipt.preview.compiledDigest}
            release={{
              key: published.receipt.preview.key,
              digest: published.receipt.preview.compiledDigest,
              plan: published.preview.plan,
              pins: { ...releaseProfile.pins, operations: {} },
              commands: published.preview.commands
            }}
            runtime={runtime}
            available={published.available}
          />
        </div>
      )}
    </section>
  )
}
