import { useCallback, useEffect, useRef, useState } from 'react'
import { callPipelineRpc } from './pipeline-api'
import {
  readWorkflowReleases,
  type WorkflowDraftPage,
  type WorkflowReleasePage
} from './pipeline-workflow-catalog'

export function useWorkflowLibrary(projectId: string, runtimeId: string | undefined) {
  const [drafts, setDrafts] = useState<WorkflowDraftPage>({ draftIds: [] })
  const [versions, setVersions] = useState<WorkflowReleasePage>({ releases: [] })
  const [error, setError] = useState('')
  const generation = useRef(0)

  const refresh = useCallback(
    async (after?: { draft?: string; release?: WorkflowReleasePage['next'] }) => {
      if (!runtimeId) {
        return
      }
      const epoch = ++generation.current
      setError('')
      try {
        const [draftPage, releasePage] = await Promise.all([
          (!after || after.draft) &&
            callPipelineRpc<WorkflowDraftPage>('pipeline.v3.template.listDrafts', {
              projectId,
              expectedRuntimeId: runtimeId,
              after: after?.draft
            }),
          (!after || after.release) && readWorkflowReleases(projectId, runtimeId, after?.release)
        ])
        if (epoch === generation.current) {
          if (draftPage) {
            setDrafts((previous) =>
              after
                ? { ...draftPage, draftIds: [...previous.draftIds, ...draftPage.draftIds] }
                : draftPage
            )
          }
          if (releasePage) {
            setVersions((previous) =>
              after
                ? { ...releasePage, releases: [...previous.releases, ...releasePage.releases] }
                : releasePage
            )
          }
        }
      } catch (cause) {
        if (epoch === generation.current) {
          setError(String(cause))
        }
      }
    },
    [projectId, runtimeId]
  )

  useEffect(() => {
    void refresh()
    return () => {
      generation.current += 1
    }
  }, [refresh])

  return { drafts, versions, error, refresh }
}
