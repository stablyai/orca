// @protected-copy: a language pack must not reword who is asking to use a secret.
/**
 * The words and shapes a person's decision about an agent's use of a secret is made from. No
 * Electron here: runtime code that only describes or records a decision can import this.
 */
import type { MessageBoxOptions } from 'electron'
import type { RpcCallerIdentity } from '../runtime/rpc/callers/rpc-caller-identity'

// Re-exported so browser-passwords and api-keys, which runtime imports, need no import of runtime.
export type { RpcCallerIdentity }

export type AgentSecretDecision =
  | { allowed: true; via: 'touch-id' | 'dialog' | 'e2e' }
  | { allowed: false; reason: 'declined' | 'unavailable' }

export type AgentSecretPrompt = {
  /**
   * macOS shows this after "Orca is trying to"; it must name the caller and the secret. Null asks
   * with the dialog alone, even where Touch ID could prompt: for a question its one line can't
   * hold, such as a program's full command line.
   */
  touchIdReason: string | null
  /** The dialog's button 1 allows; anything else declines. */
  dialog: MessageBoxOptions
}

/**
 * translateMain's shape, passed in so this file stays free of Electron. A prompt that is not
 * localized yet passes `untranslated`, so it never mixes languages.
 */
export type AgentSecretTranslate = (
  key: string,
  text: string,
  named?: Record<string, string>
) => string

/** The English text with its `{{placeholders}}` filled. */
export const untranslated: AgentSecretTranslate = (_key, text, named) =>
  text.replace(/\{\{(\w+)\}\}/g, (placeholder, name: string) => named?.[name] ?? placeholder)

/** Who asks, as main knows it. `agentSessionId` is the chat the caller claims: shown, never trusted. */
export type AgentSecretCallerIdentity = {
  caller: RpcCallerIdentity | undefined
  agentSessionId: string | undefined
  /** Set only for a bot main verified by the Orca token its run carries. */
  botName?: string
}

/**
 * The caller named for a person deciding, once to open a line ("Who: An agent …") and once inside
 * a sentence ("let an agent … sign in"). Separate catalog keys, since not every language changes a
 * word's case the same way at the start of a sentence.
 */
export type AgentSecretCallerWords = { start: string; middle: string }

export function describeAgentSecretCaller(
  who: AgentSecretCallerIdentity,
  translate: AgentSecretTranslate
): AgentSecretCallerWords {
  const { caller, agentSessionId, botName } = who
  if (botName) {
    const named = { bot: botName }
    return {
      start: translate(
        'browserPasswords.agentApproval.caller.bot.start',
        'The bot “{{bot}}”',
        named
      ),
      middle: translate(
        'browserPasswords.agentApproval.caller.bot.middle',
        'the bot “{{bot}}”',
        named
      )
    }
  }
  switch (caller?.kind) {
    case 'local-cli':
      if (agentSessionId) {
        const named = { chat: agentSessionId }
        return {
          start: translate(
            'browserPasswords.agentApproval.caller.cliChat.start',
            'An agent using the Orca CLI on this computer (chat {{chat}})',
            named
          ),
          middle: translate(
            'browserPasswords.agentApproval.caller.cliChat.middle',
            'an agent using the Orca CLI on this computer (chat {{chat}})',
            named
          )
        }
      }
      return {
        start: translate(
          'browserPasswords.agentApproval.caller.cli.start',
          'An agent using the Orca CLI on this computer'
        ),
        middle: translate(
          'browserPasswords.agentApproval.caller.cli.middle',
          'an agent using the Orca CLI on this computer'
        )
      }
    case 'paired-device': {
      const named = { device: caller.deviceId }
      return caller.agent
        ? {
            start: translate(
              'browserPasswords.agentApproval.caller.pairedAgent.start',
              'An agent on paired device {{device}}',
              named
            ),
            middle: translate(
              'browserPasswords.agentApproval.caller.pairedAgent.middle',
              'an agent on paired device {{device}}',
              named
            )
          }
        : {
            start: translate(
              'browserPasswords.agentApproval.caller.pairedDevice.start',
              'Paired device {{device}}',
              named
            ),
            middle: translate(
              'browserPasswords.agentApproval.caller.pairedDevice.middle',
              'paired device {{device}}',
              named
            )
          }
    }
    case 'desktop':
      return {
        start: translate('browserPasswords.agentApproval.caller.desktop.start', 'An Orca window'),
        middle: translate('browserPasswords.agentApproval.caller.desktop.middle', 'an Orca window')
      }
    case undefined:
      return {
        start: translate(
          'browserPasswords.agentApproval.caller.unknown.start',
          'An unidentified caller'
        ),
        middle: translate(
          'browserPasswords.agentApproval.caller.unknown.middle',
          'an unidentified caller'
        )
      }
  }
}
