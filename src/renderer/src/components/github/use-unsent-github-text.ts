import { useEffect, useId, useMemo } from 'react'
import { create } from 'zustand'
import { getEnvironmentRuntimeIdentityKey } from '@/runtime/hosts/observations/provider-runtime-context'
import { useGitHubWorkItemTarget } from '@/components/github-item-dialog/load-item-details/github-work-item-target-context'
import { githubWorkItemTargetKey } from '../../../../shared/github/work-items/work-item-target'
import type { GitHubPRReviewEvent } from '../../../../shared/github/pull-requests/pr-review-submission'

type UnsentGitHubText = { body: string; verdict: GitHubPRReviewEvent; sending: boolean }

const EMPTY: UnsentGitHubText = { body: '', verdict: 'COMMENT', sending: false }

// Session memory, like the New issue draft; its own store because it changes on every keystroke.
const useUnsentTexts = create<Record<string, UnsentGitHubText>>(() => ({}))

function read(key: string): UnsentGitHubText {
  return useUnsentTexts.getState()[key] ?? EMPTY
}

function write(key: string, patch: Partial<UnsentGitHubText>): void {
  useUnsentTexts.setState({ [key]: { ...read(key), ...patch } })
}

function discard(key: string): void {
  const { [key]: _discarded, ...rest } = useUnsentTexts.getState()
  useUnsentTexts.setState(rest, true)
}

/** Resolves true once the text went out and nothing newer was typed over it. */
async function send(key: string, post: () => Promise<boolean>): Promise<boolean> {
  const { body, sending } = read(key)
  if (sending) {
    return false
  }
  write(key, { sending: true })
  let sent = false
  try {
    sent = (await post()) && read(key).body === body
  } finally {
    if (sent) {
      discard(key)
    } else {
      write(key, { sending: false })
    }
  }
  return sent
}

/** One text box of the open issue or pull request; its unsent text outlives the page. */
export function useUnsentGitHubText(box: 'review' | 'approval' | 'comment' | `reply:${number}`) {
  const item = useGitHubWorkItemTarget()
  const instanceId = useId()
  const itemKey = item
    ? [
        getEnvironmentRuntimeIdentityKey(
          item.target.kind === 'environment' ? item.target.environmentId : null
        ),
        githubWorkItemTargetKey(item.resource)
      ].join('\0')
    : null
  const key = `${itemKey ?? instanceId}\0${box}`
  const text = useUnsentTexts((texts) => texts[key]) ?? EMPTY

  useEffect(
    () => () => {
      // Why: a verdict left without words must not wait, already picked, for the next visit.
      if (itemKey === null || !read(key).body.trim()) {
        discard(key)
      }
    },
    [itemKey, key]
  )

  const actions = useMemo(
    () => ({
      setBody: (body: string) => write(key, { body }),
      setVerdict: (verdict: GitHubPRReviewEvent) => write(key, { verdict }),
      send: (post: () => Promise<boolean>) => send(key, post),
      discard: () => discard(key)
    }),
    [key]
  )
  return { ...text, ...actions }
}
