import { useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { runWithFinally } from '@/lib/run-with-finally'
import { extractIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { shareRuntimeSshTarget } from '@/runtime/hosts/ssh/runtime-ssh-target-management'

/** A paired client opens a server's SSH host only once it is shared, and that server may have no screen
 *  of its own to share it from. */
export function ServerSshHostSharePrompt({
  environmentId,
  targetId,
  onShared
}: {
  environmentId: string
  targetId: string
  onShared: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [isSharing, setIsSharing] = useState(false)

  const share = async (): Promise<void> => {
    setIsSharing(true)
    await runWithFinally(
      async () => {
        try {
          await shareRuntimeSshTarget(environmentId, targetId)
          onShared()
        } catch (error) {
          toast.error(
            extractIpcErrorMessage(
              error,
              t('ssh.serverProject.shareFailed', 'Couldn’t share this SSH host.')
            )
          )
        }
      },
      () => setIsSharing(false)
    )
  }

  return (
    <div className="flex items-center justify-between gap-3 rounded-md border border-border px-3 py-2">
      <p className="min-w-0 flex-1 text-[11px] text-muted-foreground">
        {t(
          'ssh.serverProject.notShared',
          'Share this host to open its projects here. Every desktop and browser paired to this Orca can then use it, with your access to it.'
        )}
      </p>
      <Button
        variant="outline"
        size="xs"
        className="shrink-0"
        disabled={isSharing}
        onClick={() => void share()}
      >
        {isSharing
          ? t('ssh.serverProject.sharing', 'Sharing…')
          : t('ssh.serverProject.share', 'Share host')}
      </Button>
    </div>
  )
}
