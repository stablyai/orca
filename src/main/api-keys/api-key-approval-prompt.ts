// @protected-copy: a language pack must not reword what the user approves for an API key.
/**
 * The question a person answers before an agent uses an API key, worded for one request (`orca http
 * --key`) or for a program's grant (`orca keys run`). Every line comes from the localization
 * catalog through `translate`, as the saved-password prompt's do: translateMain in the app, passed in
 * because it loads Electron, which the runtime and CLI bundles that reach this file must not.
 */
import type { ApiKeyEntry } from '../../shared/api-keys/api-keys-types'
import {
  describeAgentSecretCaller,
  type AgentSecretPrompt,
  type AgentSecretTranslate
} from '../agent-secrets/agent-secret-caller'
import type { ApiKeyAgentCaller } from './api-key-agent'

/** What the person is asked to let through: one request, or a program until it exits. */
export type ApiKeyUseQuestion =
  | { kind: 'request'; method: string; target: string }
  | { kind: 'program'; program: string; command: string }

/**
 * Why a rule that lets this caller through asks anyway: today's uses reached the key's daily limit,
 * or Orca could not count them.
 */
export type ApiKeyPastLimit = { uses: number; limit: number } | 'uncounted'

export function apiKeyApprovalPrompt(
  translate: AgentSecretTranslate,
  entry: ApiKeyEntry,
  caller: ApiKeyAgentCaller,
  question: ApiKeyUseQuestion,
  pastLimit: ApiKeyPastLimit | null
): AgentSecretPrompt {
  const who = describeAgentSecretCaller(
    {
      caller: caller.rpc,
      agentSessionId: caller.agentSessionId,
      botName: caller.bot.kind === 'bot' ? caller.bot.name : undefined
    },
    translate
  )
  const asked = questionCopy(translate, entry, who.middle, question, pastLimit !== null)
  return {
    touchIdReason: asked.touchId,
    dialog: {
      type: 'question',
      buttons: [
        translate('apiKeyApproval.deny', 'Deny'),
        translate('apiKeyApproval.allow', 'Allow')
      ],
      defaultId: 0,
      cancelId: 0,
      title: asked.title,
      message: asked.title,
      detail: [
        translate('apiKeyApproval.who', 'Who: {{caller}}', { caller: who.start }),
        translate('apiKeyApproval.key', 'Key: {{key}} ({{service}})', {
          key: entry.name,
          service: entry.service
        }),
        ...asked.lines,
        ...(pastLimit ? ['', pastLimitLine(translate, entry, pastLimit)] : []),
        '',
        translate('apiKeyApproval.agentNeverSees', 'The key goes from Orca, never to the agent.')
      ].join('\n')
    }
  }
}

function questionCopy(
  translate: AgentSecretTranslate,
  entry: ApiKeyEntry,
  caller: string,
  question: ApiKeyUseQuestion,
  pastLimit: boolean
): { title: string; touchId: string; lines: string[] } {
  if (question.kind === 'program') {
    const named = { caller, key: entry.name, program: question.program }
    return {
      title: translate('apiKeyApproval.program.title', 'Let a program use an API key?'),
      touchId: translate(
        'apiKeyApproval.program.touchId',
        'let {{caller}} run {{program}} with {{key}} until it exits',
        named
      ),
      lines: [
        translate('apiKeyApproval.program.command', 'Command: {{command}}', {
          command: question.command
        }),
        translate(
          'apiKeyApproval.program.reach',
          'Until the program exits, it can send requests to {{hosts}} through Orca, which adds the key. The program never gets the key.',
          { hosts: entry.allowedHosts.join(', ') }
        )
      ]
    }
  }
  const named = { caller, key: entry.name, method: question.method, target: question.target }
  return {
    title: translate('apiKeyApproval.request.title', 'Use an API key?'),
    touchId: pastLimit
      ? translate(
          'apiKeyApproval.request.touchIdPastLimit',
          "let {{caller}} send {{key}} with {{method}} to {{target}}, past the key's daily limit",
          named
        )
      : translate(
          'apiKeyApproval.request.touchId',
          'let {{caller}} send {{key}} with {{method}} to {{target}}',
          named
        ),
    lines: [translate('apiKeyApproval.request.line', 'Request: {{method}} {{target}}', named)]
  }
}

function pastLimitLine(
  translate: AgentSecretTranslate,
  entry: ApiKeyEntry,
  pastLimit: ApiKeyPastLimit
): string {
  return pastLimit === 'uncounted'
    ? translate('apiKeyApproval.uncounted', "Orca could not count today's uses of {{key}}.", {
        key: entry.name
      })
    : translate(
        'apiKeyApproval.pastLimit',
        '{{key}} was used {{uses}} times today; its daily limit without asking is {{limit}}.',
        { key: entry.name, uses: String(pastLimit.uses), limit: String(pastLimit.limit) }
      )
}
