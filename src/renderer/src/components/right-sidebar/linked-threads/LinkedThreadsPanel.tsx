import { useCallback, useEffect, useMemo, useState } from 'react'
import { Loader2, RefreshCw } from 'lucide-react'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type {
  LinkedThreadRoute,
  LinkedThreadTerminalChat,
  LinkedThreadWorker
} from '../../../../../shared/linked-threads/linked-thread-worker'
import {
  listLinkedThreadWorkers,
  resolveLinkedThreadChat,
  type LinkedThreadListing,
  type LinkedThreadRelay
} from './linked-thread-requests'
import { LinkedThreadView } from './LinkedThreadView'
import { LinkedThreadWorkerList } from './LinkedThreadWorkerList'

type OpenThread = {
  title: string
  route: LinkedThreadRoute
  chat: LinkedThreadTerminalChat | null
  error: string | null
}

/** Opens the add-server flow, which pairs this desktop with the thread's own machine. */
function connectToInteract(): void {
  const state = useAppStore.getState()
  state.openSettingsTarget({ pane: 'servers', repoId: null, intent: 'add-remote-topo-server' })
  state.openSettingsPage()
}

export default function LinkedThreadsPanel({
  isVisible
}: {
  isVisible: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const environments = useAppStoreKey('runtimeEnvironments')
  const relays = useMemo<LinkedThreadRelay[]>(
    () =>
      environments.map((environment) => ({
        environmentId: environment.id,
        name: environment.name
      })),
    [environments]
  )
  const [listings, setListings] = useState<LinkedThreadListing[] | null>(null)
  const [refreshKey, setRefreshKey] = useState(0)
  const [open, setOpen] = useState<OpenThread | null>(null)

  useEffect(() => {
    if (!isVisible) {
      return
    }
    let current = true
    setListings(null)
    void listLinkedThreadWorkers(relays).then((next) => {
      if (current) {
        setListings(next)
      }
    })
    return () => {
      current = false
    }
  }, [isVisible, relays, refreshKey])

  const openWorker = useCallback(
    (relay: LinkedThreadRelay, worker: LinkedThreadWorker) => {
      const route: LinkedThreadRoute = {
        relayEnvironmentId: relay.environmentId,
        relayName: relay.name,
        originEnvironmentId: worker.originEnvironmentId,
        originName: worker.originName
      }
      const title = worker.title ?? worker.dispatchId
      if (!worker.terminalHandle) {
        setOpen({
          title,
          route,
          chat: null,
          error: t('components.linkedThreads.noTerminal', 'This worker has no terminal yet.')
        })
        return
      }
      setOpen({ title, route, chat: null, error: null })
      resolveLinkedThreadChat(route, worker.terminalHandle).then(
        (chat) =>
          setOpen((previous) =>
            previous?.route === route
              ? {
                  ...previous,
                  chat,
                  error: chat
                    ? null
                    : t(
                        'components.linkedThreads.noChat',
                        'The agent in this worker has not reported a chat session yet.'
                      )
                }
              : previous
          ),
        (error: unknown) =>
          setOpen((previous) =>
            previous?.route === route
              ? { ...previous, error: error instanceof Error ? error.message : String(error) }
              : previous
          )
      )
    },
    [t]
  )

  if (open?.chat) {
    return (
      <LinkedThreadView
        title={open.title}
        route={open.route}
        chat={open.chat}
        isVisible={isVisible}
        onBack={() => setOpen(null)}
        onConnect={connectToInteract}
      />
    )
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background">
      <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-3">
        <div className="min-w-0">
          <div className="truncate text-sm font-medium text-foreground">
            {t('components.linkedThreads.title', 'Linked threads')}
          </div>
          <div className="mt-1 text-xs text-muted-foreground">
            {t(
              'components.linkedThreads.subtitle',
              'Agents on other servers, shown read-only through a server you are connected to.'
            )}
          </div>
        </div>
        <Button
          size="xs"
          variant="ghost"
          onClick={() => setRefreshKey((key) => key + 1)}
          aria-label={t('components.linkedThreads.refresh', 'Refresh linked threads')}
        >
          <RefreshCw />
        </Button>
      </div>
      {open && (
        <div className="flex items-center gap-2 border-b border-border px-4 py-2 text-xs text-muted-foreground">
          {open.error ? (
            <span className="text-destructive">{open.error}</span>
          ) : (
            <>
              <Loader2 className="size-4 animate-spin" />
              <span className="truncate">
                {t('components.linkedThreads.opening', 'Opening {{title}}…', { title: open.title })}
              </span>
            </>
          )}
        </div>
      )}
      <LinkedThreadWorkerList listings={listings} onOpen={openWorker} />
    </div>
  )
}
