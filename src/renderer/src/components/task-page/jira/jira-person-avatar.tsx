import { useEffect, useState } from 'react'
import { cn } from '@/lib/class-names'
import { acquireJiraImageUrl } from '@/runtime/jira/runtime-jira-image-cache'
import { jiraImageReference } from '../../../../../shared/jira/jira-attachment-image'
import type { JiraUser } from '../../../../../shared/jira/jira-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { avatarInitialFor } from '../../../../../shared/text/avatar-initial'

type JiraPersonAvatarProps = {
  user?: JiraUser
  target?: RuntimeClientTarget | null
  className: string
}

export function JiraPersonAvatar(props: JiraPersonAvatarProps): React.JSX.Element {
  const owner = props.target?.kind === 'environment' ? props.target.environmentId : 'local'
  return (
    <ResolvedJiraPersonAvatar
      key={`${owner}:${props.user?.avatarImageUrl ?? props.user?.avatarUrl ?? ''}`}
      {...props}
    />
  )
}

function ResolvedJiraPersonAvatar({
  user,
  target,
  className
}: JiraPersonAvatarProps): React.JSX.Element {
  const [resolved, setResolved] = useState<string>()
  const [failed, setFailed] = useState(false)
  const reference = jiraImageReference(user?.avatarImageUrl)
  // Callers rebuild the target object on each render, so the fetch is keyed by its id.
  const environmentId = target?.kind === 'environment' ? target.environmentId : null
  const src = reference
    ? environmentId
      ? resolved
      : user?.avatarImageUrl
    : /^https?:\/\//i.test(user?.avatarUrl ?? '')
      ? user?.avatarUrl
      : undefined

  useEffect(() => {
    if (!reference || !environmentId) {
      return
    }
    const controller = new AbortController()
    let release: (() => void) | undefined
    const owner: RuntimeClientTarget = { kind: 'environment', environmentId }
    void acquireJiraImageUrl(owner, reference, controller.signal).then(
      (image) => {
        if (controller.signal.aborted) {
          image.release()
          return
        }
        release = image.release
        setResolved(image.url)
      },
      () => {
        if (!controller.signal.aborted) {
          setFailed(true)
        }
      }
    )
    return () => {
      controller.abort()
      release?.()
    }
  }, [reference, environmentId])

  const shape = 'shrink-0 rounded-full'
  if (src && !failed) {
    return (
      <img
        src={src}
        alt=""
        loading="lazy"
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        className={cn(shape, 'object-cover', className)}
      />
    )
  }
  return (
    <span
      aria-hidden="true"
      className={cn(
        shape,
        'flex items-center justify-center border border-border/50 bg-muted/40 text-3xs',
        className
      )}
    >
      {avatarInitialFor(user?.displayName) ?? '-'}
    </span>
  )
}
