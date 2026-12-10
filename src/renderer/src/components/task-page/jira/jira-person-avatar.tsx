import { useState } from 'react'
import { cn } from '@/lib/class-names'
import { jiraImageReference } from '../../../../../shared/jira/jira-attachment-image'
import type { JiraUser } from '../../../../../shared/jira/jira-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { avatarInitialFor } from '../../../../../shared/text/avatar-initial'
import { useJiraImageSrc } from './use-jira-image-src'

type JiraPersonAvatarProps = {
  user?: JiraUser
  target: RuntimeClientTarget | null
  className: string
}

export function JiraPersonAvatar(props: JiraPersonAvatarProps): React.JSX.Element {
  const owner =
    props.target?.kind === 'environment' ? props.target.environmentId : props.target?.kind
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
  const reference = target ? jiraImageReference(user?.avatarImageUrl) : null
  const image = useJiraImageSrc(target, reference, 'avatar')
  const [rawFailed, setRawFailed] = useState(false)
  const avatarClassName = cn('shrink-0 rounded-full', className)
  if (reference && !image.failed) {
    if (image.src) {
      return (
        <AvatarImage
          key={image.generation}
          src={image.src}
          onError={image.markFailed}
          className={avatarClassName}
        />
      )
    }
    return <AvatarInitial user={user} className={avatarClassName} />
  }
  // Without an authenticated image, Jira's own avatar URL still loads on sites that allow anonymous avatars.
  if (user?.avatarUrl && !rawFailed) {
    return (
      <AvatarImage
        src={user.avatarUrl}
        onError={() => setRawFailed(true)}
        className={avatarClassName}
      />
    )
  }
  return <AvatarInitial user={user} className={avatarClassName} />
}

function AvatarImage({
  src,
  onError,
  className
}: {
  src: string
  onError: () => void
  className: string
}): React.JSX.Element {
  return (
    <img
      src={src}
      alt=""
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={onError}
      className={cn('object-cover', className)}
    />
  )
}

function AvatarInitial({
  user,
  className
}: {
  user?: JiraUser
  className: string
}): React.JSX.Element {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'flex items-center justify-center border border-border/50 bg-muted/40 text-3xs',
        className
      )}
    >
      {avatarInitialFor(user?.displayName) ?? '-'}
    </span>
  )
}
