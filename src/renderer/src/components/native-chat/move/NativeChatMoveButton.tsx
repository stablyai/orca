import { Suspense, useContext, useRef, useState } from 'react'
import { ChevronDown, Server } from 'lucide-react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { cn } from '@/lib/class-names'
import { isMoveHost, NativeChatMoveContext, type MovableChat } from './native-chat-move-context'

const NativeChatMoveDialog = lazyWithRetry(() => import('./NativeChatMoveDialog'), {
  reloadKey: 'native-chat-move-dialog'
})

/** The chat whose computer's name can be clicked: it can move, and a server is paired. One on a
 *  server needs that server paired here too; a teammate's viewed computer never is. */
export function useMovableChat(supported: boolean): MovableChat | null {
  const chat = useContext(NativeChatMoveContext)
  const paired = useAppStoreKey('runtimeEnvironments', (environments) => {
    const hosts = environments.filter(isMoveHost)
    const home = chat?.target.kind === 'environment' ? chat.target.environmentId : null
    return home === null ? hosts.length > 0 : hosts.some(({ id }) => id === home)
  })
  return supported && paired ? chat : null
}

/** The computer's name under the message box, as a new chat has it; it opens the window. */
export function NativeChatMoveButton({
  chat,
  repoId,
  name,
  children
}: {
  chat: MovableChat
  repoId: string | undefined
  name: string
  children: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  return (
    <>
      <Button
        ref={button}
        type="button"
        variant="ghost"
        size="chat-footer"
        aria-haspopup="dialog"
        title={name}
        className="-ml-1.5 min-w-0 max-w-46 shrink"
        onClick={() => setOpen(true)}
      >
        <Server className="size-3 shrink-0" aria-hidden />
        {/* A long name keeps 8 characters in a narrow chat; a short one is never stretched. */}
        <span className={cn('flex items-center', name.length > 8 ? 'min-w-[8ch]' : 'shrink-0')}>
          {children}
        </span>
        <span className="sr-only">
          {t('components.native-chat.move.title', 'Move to another computer')}
        </span>
        <ChevronDown className="size-3 shrink-0 opacity-60" aria-hidden />
      </Button>
      {open ? (
        <Suspense fallback={null}>
          <NativeChatMoveDialog
            chat={chat}
            repoId={repoId}
            opener={button}
            onClose={() => setOpen(false)}
          />
        </Suspense>
      ) : null}
    </>
  )
}
