import { useLayoutEffect, useRef, useState } from 'react'
import { SearchIcon } from 'lucide-react'
import { returnFocusFromBody } from '@/components/languages/focus-return'
import { commandInputVariants } from '@/components/ui/command-list-variants'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { WorktreeJumpPaletteLoadingSkeleton } from '@/components/worktree-jump/rows/worktree-jump-palette-loading-skeleton'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  getCmdJOpeningFocus,
  setCmdJTypedQuery
} from '@/lib/workspace/search/palette/cmd-j-open-session'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'
import { useAppStoreFields } from '@/store/use-app-store-keys'

function seededQuery(session: Record<string, unknown> | null): string {
  return typeof session?.query === 'string' ? session.query : ''
}

/** Jump's opening frame while its chunk loads; what is typed here carries over to the palette. */
export function WorktreeJumpPaletteLoading(): React.JSX.Element {
  const t = useTranslate()
  const openSession = useAppStoreFields(['activeModal', 'modalData'], (state) =>
    state.activeModal === 'worktree-palette' ? state.modalData : null
  )
  // Outlives a dismissal, so a slow load can be dismissed and reopened.
  const [session, setSession] = useState(openSession)
  const [query, setQuery] = useState(() => seededQuery(openSession))
  const inputRef = useRef<HTMLInputElement>(null)
  if (openSession && openSession !== session) {
    setSession(openSession)
    setQuery(seededQuery(openSession))
  }
  useLayoutEffect(() => {
    if (openSession) {
      inputRef.current?.focus()
    }
  }, [openSession])
  const title = t('auto.components.WorktreeJumpPalette.4ee378034d', 'Jump to...')
  return (
    <Dialog
      open={openSession !== null}
      onOpenChange={(open) => !open && appStoreActions.closeModal()}
    >
      <DialogContent
        showCloseButton={false}
        aria-describedby={undefined}
        aria-busy="true"
        surface="palette-loading"
        className="@container/palette top-[min(10%,4rem)] w-[900px] max-w-[96vw] translate-y-0 overflow-hidden sm:max-w-[96vw]"
        onCloseAutoFocus={(event) => {
          const { activeModal } = useAppStore.getState()
          if (activeModal === 'worktree-palette') {
            event.preventDefault()
          } else if (activeModal === 'none' && session) {
            const opener = getCmdJOpeningFocus(session)
            returnFocusFromBody(opener instanceof HTMLElement ? opener : null)
          }
        }}
      >
        <DialogTitle className="sr-only">{title}</DialogTitle>
        <div className={cn(commandInputVariants({ variant: 'palette' }), 'mx-3 mt-3')}>
          <SearchIcon className="mr-3 size-4 shrink-0 text-muted-foreground opacity-60 forced-colors:opacity-100" />
          <Input
            ref={inputRef}
            surface="embedded"
            className="h-12"
            aria-label={title}
            placeholder={title}
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value)
              if (openSession) {
                setCmdJTypedQuery(openSession, event.target.value)
              }
            }}
          />
        </div>
        <div className="h-[min(406px,600px,calc(100vh-14rem))] overflow-hidden px-2.5 pt-2 pb-2.5">
          <WorktreeJumpPaletteLoadingSkeleton />
        </div>
        <div aria-live="polite" className="sr-only">
          {t('worktreeJumpPalette.loadingResults', 'Loading search results')}
        </div>
      </DialogContent>
    </Dialog>
  )
}
