import { useContext, useRef, useState } from 'react'
import { Play } from 'lucide-react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { chatShellCommand } from './chat-shell-command'
import { NativeChatCommandSourceContext } from './native-chat-command-source'
import { Button } from '@/components/ui/button'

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
      onClick={async (event) => {
        if (pending.current || event.detail > 1) {
          return
        }
        pending.current = true
        setOpening(true)
        try {
          const { openChatCommandToRight } = await import('./open-chat-command-to-right')
          await openChatCommandToRight(source, startup)
        } catch (error) {
          toast.error(error instanceof Error ? error.message : String(error))
        } finally {
          pending.current = false
          setOpening(false)
        }
      }}
    >
      <Play className="size-3.5" />
    </Button>
  )
}
