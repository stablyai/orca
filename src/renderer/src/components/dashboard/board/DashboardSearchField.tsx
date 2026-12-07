import { Search, X } from 'lucide-react'
import { useEffect } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ShortcutKeyCombo } from '@/components/ui/ShortcutKeyCombo'
import { useTranslate } from '@/i18n/use-translate'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { keyTokenFromInput } from '../../../../../shared/keybindings/input-key-identities'

/** The boards' search box: Cmd/Ctrl+K hint while empty, a clear button once typed in. */
export function DashboardSearchField({
  query,
  onQueryChange,
  inputRef,
  placeholder,
  label
}: {
  query: string
  onQueryChange: (query: string) => void
  inputRef: React.RefObject<HTMLInputElement | null>
  placeholder: string
  label: string
}): React.JSX.Element {
  const t = useTranslate()
  const isMac = navigator.userAgent.includes('Mac')
  return (
    <div className="relative min-w-0 flex-1">
      <Search className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
      <Input
        ref={inputRef}
        value={query}
        onChange={(event) => onQueryChange(event.target.value)}
        placeholder={placeholder}
        aria-label={label}
        className="h-7 bg-muted/55 pr-16 pl-7 text-xs"
      />
      {query ? (
        <Button
          variant="ghost"
          size="icon-xs"
          onClick={() => {
            onQueryChange('')
            // The button unmounts once the query is empty; keep focus in the search.
            inputRef.current?.focus()
          }}
          aria-label={t('dashboardPopout.search.clear', 'Clear search')}
          className="absolute top-1/2 right-0.5 -translate-y-1/2 text-muted-foreground"
        >
          <X className="size-3" />
        </Button>
      ) : (
        <ShortcutKeyCombo
          keys={[isMac ? '⌘' : 'Ctrl', 'K']}
          className="pointer-events-none absolute top-1/2 right-1 -translate-y-1/2"
          keyCapClassName="min-w-4 px-1 py-0 text-[9px] shadow-none"
          separatorClassName="text-[9px] text-muted-foreground"
        />
      )}
    </div>
  )
}

/** Cmd/Ctrl+K focuses the board's search unless typing elsewhere already. */
export function useDashboardSearchShortcut(
  inputRef: React.RefObject<HTMLInputElement | null>
): void {
  useEffect(() => {
    const handleSearchShortcut = (event: KeyboardEvent): void => {
      const platform = getShortcutPlatform()
      const usesPlatformModifier = platform === 'darwin' ? event.metaKey : event.ctrlKey
      if (!usesPlatformModifier || event.altKey || keyTokenFromInput(event, platform) !== 'K') {
        return
      }
      if (
        event.target instanceof Element &&
        event.target.closest('input, textarea, [contenteditable="true"], .xterm')
      ) {
        return
      }
      event.preventDefault()
      inputRef.current?.focus()
    }
    document.addEventListener('keydown', handleSearchShortcut)
    return () => document.removeEventListener('keydown', handleSearchShortcut)
  }, [inputRef])
}
