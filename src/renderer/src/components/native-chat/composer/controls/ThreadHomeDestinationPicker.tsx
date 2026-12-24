import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, GitBranch, LoaderCircle } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { watchChatOpenIntent } from '@/lib/agent-session/open/chat-open-intent'
import { cancelPendingBotThreadOpen } from '@/lib/agent-session/open/bot-thread-open-lifecycle'
import { startThread, type ThreadDestination } from '@/components/sidebar/threads/start-thread'
import { ThreadDestinationChoices } from '@/components/sidebar/threads/ThreadDestinationPicker'
import { useThreadDestinationIsBot } from '@/components/sidebar/threads/thread-destinations'

export function ThreadHomeDestinationPicker(): React.JSX.Element {
  const t = useTranslate()
  const repos = useAppStoreKey('repos')
  const projectGroups = useAppStoreKey('projectGroups')
  const folderWorkspaces = useAppStoreKey('folderWorkspaces')
  const worktreesByRepo = useAppStoreKey('worktreesByRepo')
  const isBot = useThreadDestinationIsBot()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const pending = useRef<AbortController | null>(null)
  useEffect(
    () => () => {
      pending.current?.abort()
      pending.current = null
    },
    []
  )
  const store = useMemo(
    () => ({ repos, projectGroups, folderWorkspaces, worktreesByRepo }),
    [repos, projectGroups, folderWorkspaces, worktreesByRepo]
  )
  const label = t('threads.pickProjectBranch', 'Choose project and branch…')
  const choose = useCallback(
    async (target: ThreadDestination) => {
      setOpen(false)
      if (pending.current) {
        return
      }
      const controller = new AbortController()
      pending.current = controller
      setBusy(true)
      cancelPendingBotThreadOpen()
      const intent = watchChatOpenIntent()
      await startThread(target, () => controller.signal.aborted || intent.moved())
        .catch((error) => {
          if (!controller.signal.aborted && !intent.moved()) {
            toast.error(
              error instanceof Error ? error.message : t('threads.error', 'Could not start thread')
            )
          }
        })
        .finally(() => {
          intent.stop()
          if (pending.current === controller) {
            pending.current = null
            setBusy(false)
          }
        })
    },
    [t]
  )
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (!busy || !next) {
          setOpen(next)
        }
      }}
    >
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="h-5.5 min-w-0 max-w-full shrink justify-start"
          aria-label={label}
          title={label}
          aria-disabled={busy}
        >
          {busy ? (
            <LoaderCircle className="size-3 animate-spin" aria-hidden />
          ) : (
            <GitBranch className="size-3" aria-hidden />
          )}
          <span className="min-w-0 overflow-x-clip text-ellipsis text-2xs whitespace-nowrap">
            {label}
          </span>
          <ChevronDown className="size-3" aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        side="top"
        className="w-80"
        onCloseAutoFocus={(event) => {
          const active = document.activeElement
          if (
            active &&
            active !== document.body &&
            event.target instanceof HTMLElement &&
            !event.target.contains(active)
          ) {
            event.preventDefault()
          }
        }}
      >
        <ThreadDestinationChoices
          store={store}
          isBot={isBot}
          showHome={false}
          onSelect={(target) => void choose(target)}
          heading={label}
        />
      </PopoverContent>
    </Popover>
  )
}
