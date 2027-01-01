// An Add org picked before its host's GitHub state was read. The setup dialog opened for it reads the
// state (and offers Retry), then runs it; closing, minimizing or reopening that setup drops it,
// as does the bot leaving its list or GitHub.
import { useLayoutEffect } from 'react'
import type { Bot } from '#shared/bot-types'
import type { BotGitHubView } from '@/lib/bots/connectors/bot-github-state'

let pending: ((installUrl: string) => void) | null = null

export function setPendingGitHubAccess(addAccess: ((installUrl: string) => void) | null): void {
  pending = addAccess
}

// Outside the hook: React Compiler can re-read a module variable after it is cleared.
function takePendingGitHubAccess(): typeof pending {
  const addAccess = pending
  pending = null
  return addAccess
}

/** Runs it once GitHub is read with an account; with none, setup's own Connect step takes over. */
export function useRunPendingGitHubAccess(bot: Bot | undefined, view: BotGitHubView): void {
  // Before paint, so setup never flashes Done on its way to the sign-in.
  useLayoutEffect(() => {
    if (!bot?.github) {
      setPendingGitHubAccess(null)
      return
    }
    if (view.status !== 'ready') {
      return
    }
    const addAccess = takePendingGitHubAccess()
    if (view.github.account) {
      addAccess?.(view.github.installUrl)
    }
  }, [bot, view])
}
