import { useState } from 'react'
import { cn } from '@/lib/class-names'
import { jiraImageOwner } from '@/runtime/jira/runtime-jira-image-cache'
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
  const image = props.user?.avatarImageUrl ?? props.user?.avatarUrl ?? ''
  return (
    <ResolvedJiraPersonAvatar
      key={props.target ? `${jiraImageOwner(props.target)}:${image}` : image}
      {...props}
    />
  )
}

function ResolvedJiraPersonAvatar({
  user,
  target,
  className
}: JiraPersonAvatarProps): React.JSX.Element {
  const [rawFailed, setRawFailed] = useState(false)
  const avatarClassName = cn('shrink-0 rounded-full', className)
  // Jira's own URL loads directly where avatars are anonymous; only a failed load pays for the authenticated read.
  if (user?.avatarUrl && !rawFailed) {
    return (
      <img
        src={user.avatarUrl}
        alt=""
        onError={() => setRawFailed(true)}
        className={avatarClassName}
      />
    )
  }
  const reference = target ? jiraImageReference(user?.avatarImageUrl) : null
  if (target && reference) {
    return (
      <AuthenticatedJiraAvatar
        user={user}
        target={target}
        reference={reference}
        className={avatarClassName}
      />
    )
  }
  return <AvatarInitial user={user} className={avatarClassName} />
}

function AuthenticatedJiraAvatar({
  user,
  target,
  reference,
  className
}: {
  user?: JiraUser
  target: RuntimeClientTarget
  reference: string
  className: string
}): React.JSX.Element {
  const image = useJiraImageSrc(target, reference, 'avatar')
  if (!image.src || image.failed) {
    return <AvatarInitial user={user} className={className} />
  }
  return (
    <img
      key={image.generation}
      src={image.src}
      alt=""
      onError={image.markFailed}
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
