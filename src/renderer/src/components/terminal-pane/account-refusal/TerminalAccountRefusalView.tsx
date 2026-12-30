import { useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { NativeChatInstallTile } from '@/components/native-chat/host-access/NativeChatInstallTile'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { DataAccountRefusal } from '#shared/agent-launch/environment/managed-data-account-resume'
import { TUI_AGENT_DISPLAY_NAMES } from '#shared/agent-launch/catalog/tui-agent-display-names'

/** Fills a terminal whose saved account is gone or can't be read, in place of the error card. */
export function TerminalAccountRefusalView({
  refusal,
  lightSurface,
  background,
  onRetry,
  onStarted
}: {
  refusal: DataAccountRefusal
  /** The terminal's own background is light, whatever the app theme. */
  lightSurface: boolean
  background: string
  /** Resolves true once the start it asked for left a terminal. */
  onRetry: () => Promise<boolean>
  onStarted: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [trying, setTrying] = useState(false)
  const agent = TUI_AGENT_DISPLAY_NAMES[refusal.provider]
  const removed = refusal.reason === 'removed'
  const buttonRef = useRef<HTMLButtonElement>(null)
  const retry = async (): Promise<void> => {
    if (trying) {
      return
    }
    setTrying(true)
    const started = await onRetry().catch(() => false)
    // The view may already be gone, and its focus with it; never take focus the user moved on.
    const focused = document.activeElement
    if (started && (focused === buttonRef.current || focused === document.body)) {
      onStarted()
    }
    setTrying(false)
  }
  return (
    <div
      role="status"
      data-terminal-account-refusal={refusal.reason}
      data-surface={lightSurface ? 'light' : 'dark'}
      className={cn(
        'absolute inset-0 z-10 flex flex-col items-center justify-center-safe overflow-y-auto scrollbar-sleek p-6 text-center text-foreground',
        !lightSurface && 'dark'
      )}
      style={{ background }}
    >
      <div className="flex w-full max-w-sm flex-col items-center">
        <NativeChatInstallTile agent={refusal.provider} failed={!removed} large />
        <h2 className="mt-4 text-sm font-semibold">
          {removed
            ? t('terminal.accountRefusal.removed', '{{agent}} account removed', { agent })
            : t('terminal.accountRefusal.unreadable', "Couldn't read the {{agent}} account", {
                agent
              })}
        </h2>
        {removed ? (
          <p className="mt-1.5 text-balance text-sm text-muted-foreground">
            {t(
              'terminal.accountRefusal.removedDetail',
              "This terminal's conversation was deleted with it."
            )}
          </p>
        ) : refusal.final ? null : (
          <Button
            ref={buttonRef}
            className="mt-5"
            // Not `disabled`, which would drop the keyboard focus while it tries.
            aria-disabled={trying}
            onClick={() => void retry()}
          >
            {trying ? <LoadingSpinner /> : null}
            {trying
              ? t('terminal.accountRefusal.trying', 'Trying again…')
              : t('terminal.accountRefusal.tryAgain', 'Try again')}
          </Button>
        )}
      </div>
    </div>
  )
}
