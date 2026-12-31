// @protected-copy: a language pack must not reword the saved-password approval prompt.
/**
 * Whether a caller may fill a saved login into a browser tab: the question a person answers through
 * agent-secret-approval.ts, worded for a saved login (caller, site, account).
 */
import type { MessageBoxOptions } from 'electron'
import { decideAgentSecretUse } from '../agent-secrets/agent-secret-approval'
import {
  describeAgentSecretCaller,
  type AgentSecretDecision,
  type RpcCallerIdentity
} from '../agent-secrets/agent-secret-caller'
import { translateMain } from '../i18n/main-i18n'
import { browserPasswordReauthMethod } from './browser-password-reauth'

export type BrowserPasswordAgentUse = {
  caller: RpcCallerIdentity | undefined
  /** Display only: the chat the CLI says it acts for. Never used to allow anything. */
  agentSessionId: string | undefined
  /** Set only for a bot main verified by its token; the prompt names it. */
  botName?: string
  origin: string
  username: string
  entryId: string
}

export type BrowserPasswordAgentDecision = AgentSecretDecision

export function browserPasswordAgentDialogOptions(use: BrowserPasswordAgentUse): MessageBoxOptions {
  const who = describeAgentSecretCaller(use, translateMain)
  return {
    type: 'warning',
    buttons: [
      translateMain('browserPasswords.agentApproval.cancel', 'Cancel'),
      translateMain('browserPasswords.agentApproval.allow', 'Allow')
    ],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
    title: translateMain('browserPasswords.agentApproval.title', 'Use a saved password?'),
    message: translateMain(
      'browserPasswords.agentApproval.message',
      'Allow sign-in with a saved password?'
    ),
    detail: [
      translateMain('browserPasswords.agentApproval.who', 'Who: {{caller}}', { caller: who.start }),
      translateMain('browserPasswords.agentApproval.site', 'Site: {{site}}', { site: use.origin }),
      use.username
        ? translateMain('browserPasswords.agentApproval.account', 'Account: {{account}}', {
            account: use.username
          })
        : translateMain('browserPasswords.agentApproval.noAccount', 'Account: (no username)'),
      '',
      translateMain(
        'browserPasswords.agentApproval.agentNeverSees',
        'Orca fills the password into that browser tab. The agent never sees it.'
      )
    ].join('\n')
  }
}

/** Asks a person whether this caller may use this saved login now. One question at a time. */
export function decideBrowserPasswordAgentUse(
  use: BrowserPasswordAgentUse
): Promise<BrowserPasswordAgentDecision> {
  const who = describeAgentSecretCaller(use, translateMain)
  return decideAgentSecretUse(
    {
      touchIdReason: use.username
        ? translateMain(
            'browserPasswords.agentApproval.touchId',
            'let {{caller}} sign in to {{site}} as {{account}}',
            { caller: who.middle, site: use.origin, account: use.username }
          )
        : translateMain(
            'browserPasswords.agentApproval.touchIdNoAccount',
            'let {{caller}} sign in to {{site}} as a saved account',
            { caller: who.middle, site: use.origin }
          ),
      dialog: browserPasswordAgentDialogOptions(use)
    },
    browserPasswordReauthMethod
  )
}
