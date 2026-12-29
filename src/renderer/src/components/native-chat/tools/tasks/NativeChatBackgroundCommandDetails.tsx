import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import type { NativeChatBackgroundTaskBlock } from '../../../../../../shared/native-chat/native-chat-types'
import { nativeChatCommandLanguage } from '../../../../../../shared/native-chat/tools/native-chat-command-language'
import { nativeChatLooksLikeCommand } from '../../../../../../shared/native-chat/tools/native-chat-tidy-command'
import { nativeChatFullCommand } from '../../../../../../shared/native-chat/tools/native-chat-tool-input-text'
import { NativeChatHighlightedCode } from '../../markdown/code/NativeChatHighlightedCode'
import { NativeChatCopyButton } from '../../messages/actions/NativeChatCopyButton'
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

/** What a background command ran and what it reported. Mounted only while its row is open. */
export function NativeChatBackgroundCommandDetails({
  block,
  output,
  sentence,
  outputFile,
  failed
}: {
  block: NativeChatBackgroundTaskBlock
  output: string | null
  sentence: string | null
  outputFile: string | null
  failed: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const call = useNativeChatLaunchCall(block.parentToolUseId)
  const launched = call ? nativeChatFullCommand(call.input) : null
  // Without its launch call, a label can still be the command itself.
  const command = launched ?? (nativeChatLooksLikeCommand(block.label) ? block.label : null)
  const language = (call && nativeChatCommandLanguage(call.name, call.input)) ?? 'bash'
  return (
    <>
      <div className="flex items-start gap-1">
        {command === null ? (
          <p className="min-w-0 flex-1">{block.label}</p>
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
      {output === null ? null : (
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
