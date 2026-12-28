import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useTranslate } from '@/i18n/use-translate'
import { PaletteRetryButton } from '../rows/worktree-jump-palette-row-content'
import { readIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { wslNotRunningRefusalDistro } from '../../../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'

/** A stopped or unverifiable distro's refusal text, which names it; null for any other failure. */
export function taskSearchWslRefusal(error: unknown): string | null {
  return wslNotRunningRefusalDistro(error) === null ? null : (readIpcErrorMessage(error) ?? null)
}

export function WorktreeJumpPaletteTaskSearchStatus({
  loading,
  searchingChats,
  failures,
  wslRefusals,
  onRetry
}: {
  loading: boolean
  /** Only while nothing else is listed. */
  searchingChats: boolean
  failures: readonly string[]
  /** Not-running refusals, which name the stopped distro; their Retry starts it. */
  wslRefusals: readonly string[]
  onRetry: () => void
}) {
  const t = useTranslate()
  if (!loading && !searchingChats && !failures.length) {
    return null
  }
  return (
    <div className="mx-3 my-2 flex items-center gap-2 text-xs text-muted-foreground" role="status">
      {loading || searchingChats ? (
        <>
          <LoadingSpinner className="size-3.5" />
          <span>
            {!searchingChats
              ? t('worktreeJumpPalette.taskSearchLoading', 'Searching tasks…')
              : loading
                ? t('worktreeJumpPalette.taskAndChatSearchLoading', 'Searching tasks and chats…')
                : t('worktreeJumpPalette.chatSearchLoading', 'Searching chats…')}
          </span>
        </>
      ) : (
        <>
          <div className="min-w-0 flex-1">
            <div className="truncate">
              {t('worktreeJumpPalette.taskSearchFailed', 'Some task sources could not be searched')}
              : {failures.join(', ')}
            </div>
            {[...new Set(wslRefusals)].map((refusal) => (
              <div key={refusal}>{refusal}</div>
            ))}
          </div>
          <PaletteRetryButton source="tasks" onRetry={onRetry} />
        </>
      )}
    </div>
  )
}
