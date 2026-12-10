import { useEffect, useRef, useState } from 'react'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { JiraImageKind } from '../../../../../shared/jira/jira-attachment-image'
import {
  acquireJiraImageUrl,
  hasCachedJiraImage,
  onJiraImageCacheInvalidated
} from '@/runtime/jira/runtime-jira-image-cache'
import { jiraImageProtocolUrl } from '@/runtime/jira/runtime-jira-image-client'

type JiraImageSrc = {
  src: string | null
  failed: boolean
  markFailed: () => void
  /** Bumped when the image cache is invalidated, so callers can remount an unchanged src. */
  generation: number
}

export function useJiraImageSrc(
  target: RuntimeClientTarget | null,
  reference: string | null,
  kind: JiraImageKind
): JiraImageSrc {
  const [resolved, setResolved] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const [generation, setGeneration] = useState(0)
  const activeRequest = useRef<AbortController | null>(null)
  // Callers may rebuild the target object on each render, so effects key on its identity fields.
  const local = target?.kind === 'local'
  const environmentId = target?.kind === 'environment' ? target.environmentId : null
  const localProtocol = local && !!reference && !hasCachedJiraImage({ kind: 'local' }, reference)
  const src = reference && localProtocol ? jiraImageProtocolUrl(reference) : resolved
  const subscribed = !!reference && (local || !!environmentId)
  useEffect(() => {
    if (!subscribed) {
      return
    }
    return onJiraImageCacheInvalidated((invalidated) => {
      if (invalidated === null || invalidated === (environmentId ?? 'local')) {
        activeRequest.current?.abort()
        setResolved(null)
        setFailed(false)
        setGeneration((value) => value + 1)
      }
    })
  }, [subscribed, environmentId])
  useEffect(() => {
    if (!reference || localProtocol || (!local && !environmentId)) {
      return
    }
    const owner: RuntimeClientTarget = environmentId
      ? { kind: 'environment', environmentId }
      : { kind: 'local' }
    const controller = new AbortController()
    activeRequest.current = controller
    let release: (() => void) | undefined
    void acquireJiraImageUrl(owner, reference, kind, controller.signal)
      .then((image) => {
        if (controller.signal.aborted) {
          image.release()
          return
        }
        release = image.release
        setResolved(image.url)
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setFailed(true)
        }
      })
    return () => {
      controller.abort()
      if (activeRequest.current === controller) {
        activeRequest.current = null
      }
      release?.()
    }
  }, [generation, kind, local, localProtocol, reference, environmentId])
  return { src, failed, markFailed: () => setFailed(true), generation }
}
