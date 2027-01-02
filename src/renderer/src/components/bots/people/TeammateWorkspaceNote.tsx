// What a viewed person's workspace says while it shows no tab: still loading, unreadable, or nothing there.
import { useSyncExternalStore } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import {
  hasHostSessionMirrorHydrated,
  subscribeHostSessionMirrorHydration
} from '@/runtime/web-session-tabs-sync/hydration/host-session-mirror-hydration'
import {
  sessionTabsStreamFailure,
  subscribeSessionTabsStreamFailures
} from '@/runtime/web-session-tabs-sync/subscriptions/session-tabs-stream-events'
import { useAppStoreEntry } from '@/store/use-app-store-keys'
import type { PersonWorkspaceKey } from '#shared/workspace/identity/person-workspace-key'
import { teammateViewOwner } from '#shared/workspace/identity/teammate-view-owner-name'
import { useWorkspaceAgent } from '@/lib/bots/workspaces/bot-workspace'
import { useViewedTeammateName } from './use-viewed-teammate-name'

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
  const failure = useSyncExternalStore(subscribeSessionTabsStreamFailures, () =>
    sessionTabsStreamFailure(teammateViewOwner(view), view)
  )
  if (name === null || !resolved || resolved.person === 'owner' || tabs?.length) {
    return null
  }
  const bot = resolved.agent.name
  return (
    <p
      key={loaded || failure ? 'answer' : 'loading'}
      role="status"
      className="pointer-events-none absolute inset-0 m-0 flex animate-in items-center justify-center px-6 text-center text-sm text-muted-foreground fade-in-0 fill-mode-backwards delay-150 motion-reduce:duration-0"
    >
      {failure === 'failed'
        ? t(
            'bots.people.workspaceFailed',
            'Couldn’t load {{name}}’s workspace. Go back and open it again.',
            { name }
          )
        : !loaded || failure === 'retrying'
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
