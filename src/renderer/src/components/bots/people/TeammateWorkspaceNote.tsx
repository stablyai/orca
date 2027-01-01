// What a viewed person's workspace says while it shows no tab: still loading, unreadable, or nothing there.
import { useEffect, useState, useSyncExternalStore } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import {
  hasHostSessionMirrorHydrated,
  subscribeHostSessionMirrorHydration
} from '@/runtime/web-session-tabs-sync/hydration/host-session-mirror-hydration'
import {
  onSessionTabsStreamFailed,
  onSessionTabsStreamFrame
} from '@/runtime/web-session-tabs-sync/subscriptions/session-tabs-stream-events'
import { useAppStoreEntry } from '@/store/use-app-store-keys'
import type { PersonWorkspaceKey } from '#shared/workspace/identity/person-workspace-key'
import { teammateViewOwner } from '#shared/workspace/identity/teammate-view-owner-name'
import { useWorkspaceAgent } from '@/lib/bots/workspaces/bot-workspace'
import { useViewedTeammateName } from './use-viewed-teammate-name'

/** Whether the last read of this workspace's tabs failed, until a frame arrives. */
function useReadFailed(view: PersonWorkspaceKey): boolean {
  const [failedView, setFailedView] = useState<PersonWorkspaceKey | null>(null)
  useEffect(() => {
    const stopFailures = onSessionTabsStreamFailed(({ worktreeId }) => {
      if (worktreeId === view) {
        setFailedView(view)
      }
    })
    const stopFrames = onSessionTabsStreamFrame(({ worktreeId }) => {
      if (worktreeId === view) {
        setFailedView(null)
      }
    })
    return () => {
      stopFailures()
      stopFrames()
    }
  }, [view])
  return failedView === view
}

export function TeammateWorkspaceNote({
  view
}: {
  view: PersonWorkspaceKey
}): React.JSX.Element | null {
  const t = useTranslate()
  const name = useViewedTeammateName(view)
  const resolved = useWorkspaceAgent(view)
  const tabs = useAppStoreEntry('unifiedTabsByWorktree', view)
  const loaded = useSyncExternalStore(subscribeHostSessionMirrorHydration, () =>
    hasHostSessionMirrorHydrated(teammateViewOwner(view), view)
  )
  const failed = useReadFailed(view)
  if (name === null || !resolved || resolved.person === 'owner' || tabs?.length) {
    return null
  }
  const bot = resolved.agent.name
  return (
    <p
      key={loaded || failed ? 'answer' : 'loading'}
      role="status"
      className="pointer-events-none absolute inset-0 m-0 flex animate-in items-center justify-center px-6 text-center text-sm text-muted-foreground fade-in-0 fill-mode-backwards delay-150 motion-reduce:duration-0"
    >
      {failed
        ? t(
            'bots.people.workspaceFailed',
            'Couldn’t load {{name}}’s workspace. Go back and open it again.',
            { name }
          )
        : !loaded
          ? t('bots.people.workspaceLoading', 'Loading {{name}}’s workspace…', { name })
          : resolved.homeSessionId === null
            ? t(
                'bots.people.workspaceNoHome',
                '{{name}} has no Home Chat yet. It starts when they open {{bot}}.',
                { name, bot }
              )
            : t('bots.people.workspaceNoTabs', '{{name}} has no open tabs.', { name })}
    </p>
  )
}
