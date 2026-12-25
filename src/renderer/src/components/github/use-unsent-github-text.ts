import { useCallback, useEffect, useId, useMemo, useSyncExternalStore } from 'react'
import { getEnvironmentRuntimeIdentityKey } from '@/runtime/hosts/observations/provider-runtime-context'
import { KeyedEntityStore } from '@/store/keyed-subscriptions/keyed-entity-store'
import { useGitHubWorkItemTarget } from '@/components/github-item-dialog/load-item-details/github-work-item-target-context'
import { githubWorkItemTargetKey } from '../../../../shared/github/work-items/work-item-target'
import type { GitHubPRReviewEvent } from '../../../../shared/github/pull-requests/pr-review-submission'

type UnsentGitHubText = { body: string; verdict: GitHubPRReviewEvent; sending: boolean }

const EMPTY: UnsentGitHubText = { body: '', verdict: 'COMMENT', sending: false }

// Session memory, like the New issue draft; its own store because it changes on every keystroke.
const unsentTexts = new KeyedEntityStore<UnsentGitHubText>()

function read(key: string): UnsentGitHubText {
  return unsentTexts.get(key) ?? EMPTY
}

function write(key: string, patch: Partial<UnsentGitHubText>): void {
  unsentTexts.set(key, { ...read(key), ...patch })
}

/** Why: a verdict left without words must not wait, already picked, for the next visit. */
function discardLeftBlank(key: string): void {
  const { body, sending } = read(key)
  if (!sending && !body.trim() && unsentTexts.keyListenerCount(key) === 0) {
    unsentTexts.delete(key)
  }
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
      unsentTexts.delete(key)
    } else if (unsentTexts.has(key)) {
      write(key, { sending: false })
      discardLeftBlank(key)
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
  const subscribe = useCallback(
    (listener: () => void) => {
      const unsubscribe = unsentTexts.subscribeKey(key, listener)
      return () => {
        unsubscribe()
        discardLeftBlank(key)
      }
    },
    [key]
  )
  const text = useSyncExternalStore(subscribe, () => read(key))

  useEffect(
    () => () => {
      if (itemKey === null) {
        unsentTexts.delete(key)
      }
    },
    [itemKey, key]
  )

  const actions = useMemo(
    () => ({
      setBody: (body: string) => write(key, { body }),
      setVerdict: (verdict: GitHubPRReviewEvent) => write(key, { verdict }),
      send: (post: () => Promise<boolean>) => send(key, post),
      discard: () => unsentTexts.delete(key)
    }),
    [key]
  )
  return { ...text, ...actions }
}
