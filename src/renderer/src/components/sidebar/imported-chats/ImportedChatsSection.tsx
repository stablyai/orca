import { Suspense, useState } from 'react'
import { ChevronRight, Import, LoaderCircle } from 'lucide-react'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'

const ImportedChats = lazyWithRetry(() => import('./ImportedChats'))

export default function ImportedChatsSection(): React.JSX.Element | null {
  const profileId = useAppStoreKey('activeOrcaProfileId')
  if (isWebClientLocation() || isPairedWebClientWindow()) {
    return null
  }
  const storageKey = `orca.sidebar.importedChats.v1.${profileId ?? 'default'}`
  return <ProfileChats key={storageKey} storageKey={storageKey} />
}

function ProfileChats({ storageKey }: { storageKey: string }): React.JSX.Element {
  const t = useTranslate()
  // Remember only the opt-in. Reopening reads current history, never a second copy of chat titles.
  const [imported, setImported] = useState(() => {
    try {
      return localStorage.getItem(storageKey) === '1'
    } catch {
      return false
    }
  })
  const [expanded, setExpanded] = useState(false)
  const label = imported
    ? t('sidebar.importedChats.title', 'Imported chats')
    : t('sidebar.importedChats.import', 'Import local chats')

  function onImported(): void {
    setImported(true)
    try {
      localStorage.setItem(storageKey, '1')
    } catch {
      // Still usable for this window when storage is unavailable.
    }
  }

  return (
    <section className="flex max-h-[40%] min-h-0 shrink-0 flex-col border-t border-worktree-sidebar-border px-2 py-1">
      {expanded ? (
        <Suspense
          fallback={<LoaderCircle className="m-1.5 size-4 animate-spin" aria-label={label} />}
        >
          <ImportedChats
            onCollapse={() => setExpanded(false)}
            onImported={imported ? undefined : onImported}
          />
        </Suspense>
      ) : (
        <Button
          variant="ghost-muted-inset"
          size="toolbar"
          className="w-full justify-start"
          aria-expanded={false}
          title={t(
            'sidebar.importedChats.hint',
            'Show local Codex, Claude Code and Antigravity conversations by project. Click a chat to resume it.'
          )}
          onClick={() => setExpanded(true)}
        >
          {imported ? <ChevronRight className="size-3.5" /> : <Import className="size-3.5" />}
          <span className="truncate">{label}</span>
        </Button>
      )}
    </section>
  )
}
