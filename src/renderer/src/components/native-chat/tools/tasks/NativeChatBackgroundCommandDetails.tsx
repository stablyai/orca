import { useContext } from 'react'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import type { NativeChatBackgroundTaskBlock } from '#shared/native-chat/native-chat-types'
import { nativeChatCommandLanguage } from '#shared/native-chat/tools/native-chat-command-language'
import { nativeChatFullCommand } from '#shared/native-chat/tools/native-chat-tool-input-text'
import { NativeChatHighlightedCode } from '../../markdown/code/NativeChatHighlightedCode'
import { NativeChatCopyButton } from '../../messages/actions/NativeChatCopyButton'
import { useBackgroundTaskOutput } from './dock/use-background-task-output'
import { WorkerDockCommandOutput } from './dock/WorkerDockCommandOutput'
import {
  NativeChatCommandLogChatContext,
  type NativeChatCommandLogChat
} from './native-chat-command-log-chat'
import { useNativeChatLaunchCall } from './native-chat-launch-call-context'

const CODE_CLASS =
  'overflow-auto whitespace-pre-wrap font-mono text-chat-code [overflow-wrap:anywhere] scrollbar-sleek'

export function NativeChatBackgroundCommandOutput({
  output,
  failed
}: {
  output: string
  failed: boolean
}): React.JSX.Element {
  return (
    <pre
      data-native-chat-code-content
      className={cn(
        CODE_CLASS,
        'max-h-72',
        failed ? 'text-destructive' : 'text-chat-foreground-faint'
      )}
    >
      {output}
    </pre>
  )
}

function CommandLog({
  taskId,
  running,
  chat
}: {
  taskId: string
  running: boolean
  chat: NativeChatCommandLogChat
}): React.JSX.Element | null {
  const t = useTranslate()
  const { output, unavailable } = useBackgroundTaskOutput(
    taskId,
    running,
    chat.sessionId,
    chat.target
  )
  if (!output?.text && !unavailable && !running) {
    return null
  }
  return (
    <div className="border-t border-chat-code-border pt-1.5">
      {output?.text ? (
        <WorkerDockCommandOutput text={output.text} truncated={output.truncated} />
      ) : (
        <p className="text-xs text-chat-foreground-faint">
          {unavailable
            ? t('components.native-chat.workerDock.commandOutputMissing', 'Output unavailable')
            : t('components.native-chat.workerDock.commandOutputPending', 'No output yet.')}
        </p>
      )}
    </div>
  )
}

/** What a background command ran and what it reported. Mounted only while its row is open. */
export function NativeChatBackgroundCommandDetails({
  block,
  label,
  output,
  sentence,
  outputFile,
  failed
}: {
  block: NativeChatBackgroundTaskBlock
  /** The task's name, shown when its launch call is not loaded. */
  label: string
  output: string | null
  sentence: string | null
  outputFile: string | null
  failed: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const logChat = useContext(NativeChatCommandLogChatContext)
  const call = useNativeChatLaunchCall(block.parentToolUseId)
  // Only the launch call is exact: a label can be a description, or a command flattened and cut short.
  const command = call ? nativeChatFullCommand(call.input) : null
  const language = (call && nativeChatCommandLanguage(call.name, call.input)) ?? 'bash'
  return (
    <>
      <div className="flex items-start gap-1">
        {command === null ? (
          <p className="min-w-0 flex-1">{label}</p>
        ) : (
          <>
            <pre
              data-native-chat-code-content
              className={cn(CODE_CLASS, 'max-h-48 min-w-0 flex-1 py-0.5')}
            >
              <NativeChatHighlightedCode code={command} language={language} />
            </pre>
            <NativeChatCopyButton
              text={command}
              label={t('components.native-chat.workerDock.copyCommand', 'Copy command')}
              platformLineEndings
              className="-mr-1"
            />
          </>
        )}
      </div>
      {output === null ? (
        logChat && (
          <CommandLog taskId={block.taskId} running={block.state === 'working'} chat={logChat} />
        )
      ) : (
        <div className="border-t border-chat-code-border pt-1.5">
          <NativeChatBackgroundCommandOutput output={output} failed={failed} />
        </div>
      )}
      {sentence === null ? null : <p className="text-xs text-chat-foreground-faint">{sentence}</p>}
      {outputFile === null ? null : (
        <p className="text-xs text-chat-foreground-faint">{outputFile}</p>
      )}
    </>
  )
}
