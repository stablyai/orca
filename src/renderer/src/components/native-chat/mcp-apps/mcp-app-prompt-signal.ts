import type { ConfirmationDialogOptions } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import type { Translate } from '@/i18n/use-translate'

/** Asks with a signal of the prompt's own: the frame's abort withdraws it, and once the prompt
 *  settles the frame's signal holds nothing of it (the dialog keeps a listener on the signal it gets). */
export async function askWithPromptSignal<T>(
  frame: AbortSignal,
  ask: (signal: AbortSignal) => Promise<T>
): Promise<T> {
  const prompt = new AbortController()
  const withdraw = (): void => prompt.abort()
  if (frame.aborted) {
    withdraw()
  }
  frame.addEventListener('abort', withdraw, { once: true })
  try {
    return await ask(prompt.signal)
  } finally {
    frame.removeEventListener('abort', withdraw)
  }
}

export function mcpAppToolPrompt(
  t: Translate,
  server: string,
  tool: string,
  args: Record<string, unknown>,
  checkOutcome?: 'unknown' | 'not-dispatched'
): ConfirmationDialogOptions {
  if (checkOutcome === 'not-dispatched') {
    return {
      title: t(
        'components.native-chat.mcpApp.clearTitle',
        'Clear the unsent call for {{server}}?',
        { server }
      ),
      subtitle: t(
        'components.native-chat.mcpApp.clearSubtitle',
        'The host did not send this tool call. Clearing its receipt does not run the tool.'
      ),
      description: tool || undefined,
      descriptionClassName:
        'max-h-48 overflow-y-auto whitespace-pre-wrap break-all font-mono text-xs',
      confirmLabel: t('components.native-chat.mcpApp.clearReceipt', 'Clear receipt'),
      surface: 'security'
    }
  }
  return {
    title: checkOutcome
      ? t('components.native-chat.mcpApp.checkTitle', 'Check the previous result for {{server}}', {
          server
        })
      : t('components.native-chat.mcpApp.confirmTitle', 'Let the {{server}} app run {{tool}}?', {
          server,
          tool
        }),
    subtitle: checkOutcome
      ? t(
          'components.native-chat.mcpApp.checkSubtitle',
          'The previous action may already have run. Check its result before retrying. This only clears the warning and does not run the requested tool.'
        )
      : t(
          'components.native-chat.mcpApp.confirmSubtitle',
          "Your agent doesn't ask before running tools an app calls."
        ),
    // Every argument the call sends stays readable, a long one scrolling in place.
    description: checkOutcome ? tool || undefined : JSON.stringify(args, null, 2),
    descriptionClassName:
      'max-h-48 overflow-y-auto whitespace-pre-wrap break-all font-mono text-xs',
    confirmLabel: checkOutcome
      ? t('components.native-chat.mcpApp.checked', 'I checked the result')
      : t('components.native-chat.mcpApp.confirmRun', 'Run'),
    surface: 'security'
  }
}
