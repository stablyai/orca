import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createNonSecureContextUuid } from '../../../../shared/identifiers/non-secure-context-uuid'
import {
  decodePipelineJson,
  encodePipelineJson,
  pipelineJsonObject
} from '../../../../shared/pipelines/v3/canonical-json'
import {
  WorkflowDraft,
  WorkflowDraftDocument,
  type WorkflowCompilerProfile,
  type WorkflowPlan
} from '../../../../shared/pipelines/v3/workflow-contract'
import {
  AUTOMATIC_WORKFLOW_PROFILE,
  automaticWorkflowProfile
} from '../../../../shared/pipelines/v3/workflow-native-profile'
import { workflowUsesRetiredChecks } from '../../../../shared/pipelines/v3/workflow-compiler'
import { isWorkflowParallelStage } from '../../../../shared/pipelines/v3/workflow-parallel-validation'
import {
  WORKFLOW_COMMAND_CAPABILITY,
  WORKFLOW_COMPOSITION_CAPABILITY,
  isWorkflowCompositionProfile,
  isWorkflowCommandProfile,
  isWorkflowGroupedProfile,
  GROUPED_WORKFLOW_CAPABILITY,
  workflowCommandStage
} from '../../../../shared/pipelines/v3/workflow-command-profile'
import { callPipelineRpc } from './pipeline-api'
import { projectCanvasDocument } from './workflow-canvas-document'
import { projectWorkflowGraph } from './workflow-canvas-graph'
import { settlePipelineManagerRequest } from './pipeline-manager-request'

type WorkflowDiscovery = {
  contractVersion: number
  compilerProfile: WorkflowCompilerProfile
  compilerProfiles?: WorkflowCompilerProfile[]
  execution?: Record<string, number>
  host?: string
}

export type WorkflowAuthoringRuntime = WorkflowDiscovery & { runtimeId: string }
export type WorkflowDraftResult = { draft: WorkflowDraftDocument; jsonText: string }

export function workflowCapability(
  runtime: WorkflowAuthoringRuntime,
  plan: WorkflowPlan,
  profileId: string
) {
  const profiles = runtime.compilerProfiles ?? [runtime.compilerProfile]
  const selected =
    profileId === AUTOMATIC_WORKFLOW_PROFILE ? automaticWorkflowProfile(plan).id : profileId
  const profile = profiles.find(({ id }) => id === selected)
  if (!profile) {
    return selected
  }
  if (isWorkflowGroupedProfile(profile.pins)) {
    if (runtime.execution?.[GROUPED_WORKFLOW_CAPABILITY] !== 1) {
      return `${GROUPED_WORKFLOW_CAPABILITY}@1`
    }
    return plan.stages.some(workflowCommandStage) &&
      runtime.execution?.[WORKFLOW_COMMAND_CAPABILITY] !== 1
      ? `${WORKFLOW_COMMAND_CAPABILITY}@1`
      : undefined
  }
  const entry = plan.stages.find(({ id }) => id === plan.entryStageId)
  const capability = isWorkflowCommandProfile(profile.pins)
    ? entry && isWorkflowParallelStage(entry)
      ? 'workflow.parallel'
      : WORKFLOW_COMMAND_CAPABILITY
    : entry?.kind === 'model'
      ? 'model.pinnedChat'
      : entry?.kind === 'operation'
        ? 'operation.argv'
        : entry && isWorkflowParallelStage(entry)
          ? 'workflow.parallel'
          : undefined
  if (
    isWorkflowCompositionProfile(profile.pins) &&
    runtime.execution?.[WORKFLOW_COMPOSITION_CAPABILITY] !== 1
  ) {
    return `${WORKFLOW_COMPOSITION_CAPABILITY}@1`
  }
  if (capability) {
    return runtime.host === 'local' &&
      profile.pins.capabilities[capability] === 1 &&
      runtime.execution?.[capability] === 1
      ? undefined
      : `${capability}@1`
  }
  return profileId
}

export function useWorkflowRuntime(open: boolean, projectId: string) {
  const [selection, setSelection] = useState<{
    projectId: string
    runtime: WorkflowAuthoringRuntime
  }>()
  useEffect(() => {
    if (!open) {
      return
    }
    let current = true
    void callPipelineRpc<WorkflowDiscovery>('pipeline.v3.template.discover', { projectId }).then(
      (result) => {
        if (current) {
          setSelection(
            result.contractVersion === 3 && result.compilerProfile
              ? { projectId, runtime: result }
              : undefined
          )
        }
      },
      () => {
        if (current) {
          setSelection(undefined)
        }
      }
    )
    return () => {
      current = false
    }
  }, [open, projectId])
  return selection?.projectId === projectId ? selection.runtime : undefined
}

type History = { text: string; undo: string[]; redo: string[] }
const historyLimit = 32

function inspect(text: string) {
  if (!text) {
    return {}
  }
  try {
    const document = decodePipelineJson(text)
    if (workflowUsesRetiredChecks(document)) {
      return { document, retired: true }
    }
    const canvas = projectCanvasDocument(document)
    const parsed = WorkflowDraft.safeParse(document)
    return {
      document,
      canvas,
      graph: canvas && projectWorkflowGraph(canvas),
      draft: parsed.data,
      draftDocument: WorkflowDraftDocument.safeParse(document).data,
      schemaIssues: parsed.error?.issues
    }
  } catch (cause) {
    return { parseError: cause instanceof Error ? cause.message : String(cause) }
  }
}

function updateSavedRevision(
  text: string,
  before: WorkflowDraftDocument,
  after: WorkflowDraftDocument
) {
  try {
    const raw = decodePipelineJson(text)
    if (
      pipelineJsonObject(raw) &&
      raw.projectId === before.projectId &&
      raw.draftId === before.draftId &&
      raw.draftRevision === before.draftRevision
    ) {
      return encodePipelineJson({ ...raw, draftRevision: after.draftRevision })
    }
  } catch {
    // Keep incomplete text available in undo.
  }
  return text
}

export function useWorkflowDraft(initial?: WorkflowDraftResult) {
  const [history, setHistory] = useState<History>(() => ({
    text: initial?.jsonText ?? '',
    undo: [],
    redo: []
  }))
  const [revisions, setRevisions] = useState<ReadonlyMap<string, WorkflowDraftResult>>(
    () => new Map(initial ? [[initial.draft.draftId, initial]] : [])
  )
  const inspected = useMemo(() => inspect(history.text), [history.text])
  const saved = inspected.draftDocument && revisions.get(inspected.draftDocument.draftId)
  const clean = Boolean(saved && saved.jsonText === history.text)

  function edit(text: string) {
    setHistory((previous) =>
      previous.text === text
        ? previous
        : {
            text,
            undo: [...previous.undo.slice(1 - historyLimit), previous.text],
            redo: []
          }
    )
  }

  function travel(direction: 'undo' | 'redo') {
    setHistory((previous) => {
      const text = previous[direction].at(-1)
      if (text === undefined) {
        return previous
      }
      const other = direction === 'undo' ? 'redo' : 'undo'
      return {
        ...previous,
        text,
        [direction]: previous[direction].slice(0, -1),
        [other]: [...previous[other], previous.text]
      }
    })
  }

  function remember(result: WorkflowDraftResult, before?: WorkflowDraftDocument) {
    setRevisions((previous) => new Map(previous).set(result.draft.draftId, result))
    if (!before) {
      edit(result.jsonText)
      return
    }
    setHistory((previous) => ({
      text: result.jsonText,
      undo: previous.undo.map((text) => updateSavedRevision(text, before, result.draft)),
      redo: previous.redo.map((text) => updateSavedRevision(text, before, result.draft))
    }))
  }

  return {
    ...inspected,
    text: history.text,
    saved,
    clean,
    edit,
    remember,
    travel,
    canUndo: history.undo.length > 0,
    canRedo: history.redo.length > 0
  }
}

export function useWorkflowRequest() {
  const [busy, setBusy] = useState<string>()
  const [failure, setFailure] = useState<{ kind: string; message: string }>()
  const mutation = useRef<{ key: string; requestId: string }>(undefined)

  function requestId(key: string) {
    if (mutation.current?.key !== key) {
      mutation.current = { key, requestId: createNonSecureContextUuid() }
    }
    return mutation.current.requestId
  }

  function perform(kind: string, action: () => Promise<void>) {
    setFailure(undefined)
    setBusy(kind)
    return settlePipelineManagerRequest(
      action,
      (cause) => {
        const message = cause instanceof Error ? cause.message : String(cause)
        setFailure({
          kind,
          message: message.replace(
            /^Error invoking remote method 'pipelineOwner:publishWorkflow': Error: /,
            ''
          )
        })
      },
      () => setBusy(undefined)
    )
  }
  return {
    busy,
    error: failure?.message ?? '',
    failure,
    clearFailure: useCallback(() => setFailure(undefined), []),
    requestId,
    perform
  }
}
