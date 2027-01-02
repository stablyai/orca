import { useState } from 'react'
import { ChevronRight, Copy } from 'lucide-react'
import {
  issueCopiedMessage,
  issueCopyFailedMessage
} from '@/components/clipboard/issue-copy-target-messages'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { copyClipboardText } from '@/lib/clipboard/copy-clipboard-text'
import { AgentCommandOverrideInput } from '../../../agent/launch-settings/AgentCommandOverrideInput'

type DshSetupHelpProps = {
  command: Omit<React.ComponentProps<typeof AgentCommandOverrideInput>, 'disabled' | 'note'>
}

export function DshSetupHelp({ command }: DshSetupHelpProps): React.JSX.Element {
  const t = useTranslate()
  // Fixed while mounted, so Reset doesn't close the section around the field.
  const [startsOpen] = useState(Boolean(command.cmdOverride))
  const prompt = t(
    'settings.agents.dshSetupPrompt',
    'Help me set up DeepSeek Harness for Orca. First ask which host I use (this computer, WSL or remote) and its operating system. Orca needs the dsh command on that host. Chat can work without dsh on PATH, but terminal sessions need it there plus dsh-tui or dst. On Windows, DeepSeek Harness Desktop can register dsh through Manage dsh Command… → Install or Repair. If I moved the app, I should open it from its new location and choose Install. When setup is done, tell me to select Refresh in Orca under Settings → Agents. Explain each step and ask before changing anything. Don’t ask for passwords, API keys, account details or full logs.'
  )
  return (
    <div className="space-y-3 text-settings-detail">
      <p>
        {t(
          'settings.agents.dshSetupLead',
          'Orca looks for the dsh command on the selected host (this computer, WSL or remote). A Windows shortcut alone may not register it. WSL and remote hosts need their own copy.'
        )}
      </p>
      <ol className="list-decimal space-y-1 pl-5">
        <li>
          {t(
            'settings.agents.dshSetupWindows',
            'On Windows, open DeepSeek Harness Desktop and choose Manage dsh Command… → Install or Repair. If you moved the app, open it from its new location and choose Install.'
          )}
        </li>
        <li>{t('auto.components.settings.AgentsPane.0d9e293a02', 'Refresh')}</li>
      </ol>
      <Button
        type="button"
        variant="outline"
        size="xs"
        onClick={() =>
          void copyClipboardText({
            text: prompt,
            successMessage: issueCopiedMessage('prompt'),
            failureMessage: issueCopyFailedMessage('prompt')
          })
        }
      >
        <Copy />
        {t('settings.agents.dshSetupCopy', 'Copy to AI')}
      </Button>
      <details open={startsOpen} className="group space-y-2">
        <summary className="flex w-full cursor-pointer list-none items-center gap-1 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
          {t('settings.agents.defaultSurfaceTerminal', 'Terminal')}
          <ChevronRight
            aria-hidden="true"
            className="size-3.5 shrink-0 transition-transform motion-reduce:transition-none group-open:rotate-90"
          />
        </summary>
        <AgentCommandOverrideInput
          key={command.cmdOverride ?? command.defaultCmd}
          {...command}
          note={t(
            'settings.agents.dshSetupTerminalNote',
            'Optional. Terminal sessions need dsh on PATH plus dsh-tui or dst. Chat can work without dsh on PATH. Command only affects terminal sessions.'
          )}
        />
      </details>
    </div>
  )
}
