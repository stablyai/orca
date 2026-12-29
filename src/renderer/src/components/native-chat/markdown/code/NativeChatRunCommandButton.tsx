import { useContext, useRef, useState } from 'react'
import { errorMessage } from '#shared/errors/error-message'
import { Play } from 'lucide-react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { chatShellCommand, type ChatShellCommand } from './chat-shell-command'
import {
  NativeChatCommandSourceContext,
  type NativeChatCommandSource
} from './native-chat-command-source'
import { Button } from '@/components/ui/button'

async function runChatCommand(
  source: NativeChatCommandSource,
  startup: ChatShellCommand
): Promise<void> {
  const { openChatCommandToRight } = await import('./open-chat-command-to-right')
  await openChatCommandToRight(source, startup)
}

export function NativeChatRunCommandButton({
  language,
  code
}: {
  language: string
  code: string
}): React.JSX.Element | null {
  const source = useContext(NativeChatCommandSourceContext)
  const t = useTranslate()
  const pending = useRef(false)
  const [opening, setOpening] = useState(false)
  if (!source) {
    return null
  }
  const startup = chatShellCommand(language, code, source.cwd)
  if (!startup) {
    return null
  }
  const label = t('components.native-chat.runCode', 'Run in terminal')
  return (
    <Button
      type="button"
      variant="chat-tool"
      size="icon-xs"
      title={label}
      aria-label={label}
      disabled={opening}
      onClick={(event) => {
        if (pending.current || event.detail > 1) {
          return
        }
        pending.current = true
        setOpening(true)
        void runChatCommand(source, startup)
          .catch((error: unknown) => toast.error(errorMessage(error)))
          .finally(() => {
            pending.current = false
            setOpening(false)
          })
      }}
    >
      <Play className="size-3.5" />
    </Button>
  )
}
