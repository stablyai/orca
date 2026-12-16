import React, { useEffect, useState } from 'react'
import { lazyWithPreload } from '@/app-shell/startup/lazy-with-retry'
import { LoadingMarker } from '@/components/sidebar/SidebarLoadingStatus'
import { useBots } from '@/lib/bot-catalog'
import { useBotGroups } from '@/lib/bot-group-list'
import { useKnownNoBot } from '@/lib/bot-known-no-bot'
import { useSharedBotRequests } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { BOTS_GROUP_KEY } from '../../../../shared/sidebar-list/sections/group-keys'
import type { SidebarBotsSectionProps } from './SidebarBotsSection'
import { SidebarBotsEmptySection } from './SidebarBotsEmptySection'

// Set while this profile lists anything in Bots, so a later launch loads the full section at once.
const LISTED_HINT_KEY = 'orca.bots.sidebarListed.v1'

function readListedHint(): boolean {
  try {
    return localStorage.getItem(LISTED_HINT_KEY) === '1'
  } catch {
    return false
  }
}

function writeListedHint(listed: boolean): void {
  try {
    if (listed) {
      localStorage.setItem(LISTED_HINT_KEY, '1')
    } else {
      localStorage.removeItem(LISTED_HINT_KEY)
    }
  } catch {
    // Storage unavailable: each launch starts from the empty section.
  }
}

const Full = lazyWithPreload(
  () =>
    import('./SidebarBotsSectionContent').then((module) => ({
      default: module.SidebarBotsSectionContent
    })),
  { reloadKey: 'sidebar-bots-section-content' }
)

// Already lazy inside; this keeps its wrapper out of the empty section's chunk too.
const CreationDialog = lazyWithPreload(
  () => import('./lazy-bot-dialogs').then((module) => ({ default: module.LazyBotCreationDialog })),
  { reloadKey: 'lazy-bot-dialogs' }
)

if (readListedHint()) {
  Full.preload()
}

const preloadOnIntent = (): void => {
  Full.preload()
  CreationDialog.preload()
}

/**
 * The main sidebar's Bots section. With nothing listed it renders the light empty section; the full
 * list (rows, search, drag, folded preview) loads once a bot, group or share request exists, the
 * section folds, or the pointer or focus reaches it.
 */
export function SidebarBotsSectionGate({
  sidebarOpen = true,
  ...props
}: SidebarBotsSectionProps & { sidebarOpen?: boolean }): React.JSX.Element {
  const botCount = useBots().length
  const groupCount = useBotGroups().length
  const requestCount = useSharedBotRequests().length
  const listed = botCount > 0 || groupCount > 0 || requestCount > 0
  const knownEmpty = useKnownNoBot(!listed) && !listed
  const collapsed = useAppStoreKey('collapsedGroups', (groups) => groups.has(BOTS_GROUP_KEY))
  // Sticky: the full section owns its dialogs and menus, so it never unmounts back to the light one.
  const [startedEmpty] = useState(() => !Full.isLoaded() && !readListedHint())
  const [full, setFull] = useState(!startedEmpty)
  const [creation, setCreation] = useState<'new' | 'import' | null>(null)
  if (!full && (listed || collapsed)) {
    setFull(true)
  }
  useEffect(() => {
    if (listed || knownEmpty) {
      writeListedHint(listed)
    }
  }, [listed, knownEmpty])

  // A fold must commit inside the fold's view transition, so it waits for the full section's chunk.
  const toggleFold = (): void => {
    if (Full.isLoaded()) {
      appStoreActions.toggleCollapsedGroup(BOTS_GROUP_KEY)
      return
    }
    Full.load().then(
      () => appStoreActions.toggleCollapsedGroup(BOTS_GROUP_KEY),
      () => undefined
    )
  }
  const empty = (
    <SidebarBotsEmptySection
      reorderable={props.reorderable ?? false}
      onToggleFold={toggleFold}
      onNewBot={() => setCreation('new')}
      onImport={() => setCreation('import')}
      onIntent={preloadOnIntent}
    />
  )
  return (
    <>
      {full ? (
        <Full.WithFallback
          {...props}
          sidebarOpen={sidebarOpen}
          recoveryEnabled={sidebarOpen}
          // The light section stays up while the full one loads, so a first bot never blanks the header.
          fallback={startedEmpty ? empty : <LoadingMarker active={sidebarOpen} />}
        />
      ) : (
        empty
      )}
      {/* Outside the swap: creating the first bot switches sections while this dialog is still open. */}
      {creation ? (
        <CreationDialog.WithFallback
          fallback={null}
          mode={creation}
          onClose={() => setCreation(null)}
          onCreated={props.onOpenBot}
          onImport={() => setCreation('import')}
        />
      ) : null}
    </>
  )
}
