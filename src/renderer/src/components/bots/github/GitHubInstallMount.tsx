import React, { Suspense, useEffect } from 'react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import {
  resumeGitHubInstall,
  useGitHubInstallRecord
} from '@/lib/bots/connectors/bot-github-install-record'

const GitHubInstallSurface = lazyWithRetry(
  () =>
    import('./GitHubInstallSurface').then((module) => ({ default: module.GitHubInstallSurface })),
  { reloadKey: 'github-install-surface' }
)

/** Always mounted, so a minimized setup outlives the bot's page; nothing loads until one is in progress. */
export function GitHubInstallMount(): React.JSX.Element | null {
  const record = useGitHubInstallRecord()
  useEffect(resumeGitHubInstall, [])
  return record ? (
    <Suspense fallback={null}>
      <GitHubInstallSurface record={record} />
    </Suspense>
  ) : null
}
