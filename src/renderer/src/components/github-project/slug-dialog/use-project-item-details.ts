import { useEffect, useRef, useState } from 'react'
import type { GitHubItemDialogProjectOrigin } from '@/components/github-item-dialog/load-item-details/github-item-dialog-types'
import { translate } from '@/i18n/i18n'
import { gitHubSlugApiForTarget } from '@/runtime/repository-github/github-slug-owner-api'
import type { GitHubWorkItemDetails } from '../../../../../shared/github/work-items/work-item-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { projectViewErrorMessage } from '../auth-errors/project-view-error-copy'

export function useProjectItemDetails(
  { owner, repo, host, number, type }: GitHubItemDialogProjectOrigin,
  sourceTarget: RuntimeClientTarget
) {
  const [details, setDetails] = useState<GitHubWorkItemDetails | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const requestIdRef = useRef(0)

  useEffect(() => {
    requestIdRef.current += 1
    const rid = requestIdRef.current
    setLoading(true)
    setError(null)
    setDetails(null)
    const request = gitHubSlugApiForTarget(sourceTarget).projectWorkItemDetailsBySlug({
      owner,
      repo,
      host,
      number,
      type,
      // Opening an item is a click, so it may start a stopped WSL distro.
      wakeWslDistro: true
    })
    request
      .then((res) => {
        if (rid !== requestIdRef.current) {
          return
        }
        if (res.ok) {
          setDetails(res.details)
        } else {
          setError(projectViewErrorMessage(res.error))
        }
      })
      .catch((err) => {
        if (rid !== requestIdRef.current) {
          return
        }
        setError(
          err instanceof Error
            ? err.message
            : translate('projectViews.picker.detailsFailed', 'Failed to load details')
        )
      })
      .finally(() => {
        if (rid !== requestIdRef.current) {
          return
        }
        setLoading(false)
      })
  }, [owner, repo, host, number, type, sourceTarget])

  return { details, setDetails, loading, error }
}
