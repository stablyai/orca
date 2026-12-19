import React from 'react'

import '@/i18n/i18n'
import '../activity/worktree-card-empty-inputs'

export function FilledBellIcon(props: React.ComponentProps<'svg'>): React.JSX.Element {
  return (
    <svg viewBox="0 0 24 24" aria-hidden {...props}>
      <path
        fill="currentColor"
        fillRule="evenodd"
        clipRule="evenodd"
        d="M5.25 9A6.75 6.75 0 0 1 12 2.25 6.75 6.75 0 0 1 18.75 9v3.75c0 .526.214 1.03.594 1.407l.53.532a.75.75 0 0 1-.53 1.28H4.656a.75.75 0 0 1-.53-1.28l.53-.532A1.989 1.989 0 0 0 5.25 12.75V9Zm6.75 12a3 3 0 0 0 2.996-2.825.75.75 0 0 0-.748-.8h-4.5a.75.75 0 0 0-.748.8A3 3 0 0 0 12 21Z"
      />
    </svg>
  )
}

export function PullRequestIcon({
  className,
  'aria-hidden': ariaHidden = true
}: {
  className?: string
  'aria-hidden'?: React.AriaAttributes['aria-hidden']
}): React.JSX.Element {
  return (
    <svg viewBox="0 0 16 16" aria-hidden={ariaHidden} fill="currentColor" className={className}>
      <path
        fillRule="evenodd"
        d="M7.177 3.073L9.573.677A.25.25 0 0110 .854v4.792a.25.25 0 01-.427.177L7.177 3.427a.25.25 0 010-.354zM3.75 2.5a.75.75 0 100 1.5.75.75 0 000-1.5zm-2.25.75a2.25 2.25 0 113 2.122v5.256a2.25 2.25 0 11-1.5 0V5.372A2.25 2.25 0 011.5 3.25zM11 2.5h-1V4h1a1.5 1.5 0 011.5 1.5v5.628a2.25 2.25 0 101.5 0V5.5A3 3 0 0011 2.5zm1 10.25a.75.75 0 111.5 0 .75.75 0 01-1.5 0zM3.75 12a.75.75 0 100 1.5.75.75 0 000-1.5z"
      />
    </svg>
  )
}

export function MergeQueueIcon({
  className,
  'aria-hidden': ariaHidden = true
}: {
  className?: string
  'aria-hidden'?: React.AriaAttributes['aria-hidden']
}): React.JSX.Element {
  return (
    <svg viewBox="0 0 16 16" aria-hidden={ariaHidden} fill="currentColor" className={className}>
      <path
        fillRule="evenodd"
        d="M3.75 4.5a1.25 1.25 0 1 0 0-2.5 1.25 1.25 0 0 0 0 2.5ZM3 7.75a.75.75 0 0 1 1.5 0v2.878a2.251 2.251 0 1 1-1.5 0Zm.75 5.75a.75.75 0 1 0 0-1.5.75.75 0 0 0 0 1.5Zm5-7.75a1.25 1.25 0 1 1-2.5 0 1.25 1.25 0 0 1 2.5 0Zm5.75 2.5a2.25 2.25 0 1 1-4.5 0 2.25 2.25 0 0 1 4.5 0Z"
      />
    </svg>
  )
}

export function DetachedHeadIcon({ className }: { className?: string }): React.JSX.Element {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      <g transform="rotate(-16 12 9.2)">
        <ellipse cx={12} cy={9.2} rx={5.2} ry={6.3} />
        <path d="M7 8.6c1.6.6 3.3.9 5 .9s3.4-.3 5-.9" />
        <path d="M12.4 3c.8 1.9 1 4.1 1 6.2s-.2 4.3-1 6.2" />
      </g>
      <circle cx={12} cy={20} r={1.7} fill="currentColor" />
      <path d="M5.5 20h4.8" />
      <path d="M13.7 20h4.8" />
    </svg>
  )
}
