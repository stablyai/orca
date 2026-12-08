import { apiKeyUsesToday } from '../../shared/api-keys/api-key-use-limits'
import {
  API_KEY_REDACTED,
  apiKeyEchoForms,
  scrubApiKeyBytes
} from '../../shared/api-keys/api-key-scrub'
import { formatCliCommandForApproval } from '../../shared/cli-vault/cli-vault-policy'
import type { CliVaultAgentView, CliVaultEntry } from '../../shared/cli-vault/cli-vault-types'
import { redactKnownSecretValues } from '../../shared/observability/known-secret-values'
import type { BrowserPasswordAgentAuditCaller } from '../../shared/browser/passwords/browser-password-agent-access'
import type { AgentSecretPrompt } from '../agent-secrets/agent-secret-caller'

export function cliVaultAgentView(entry: CliVaultEntry, now: number): CliVaultAgentView {
  return {
    name: entry.name,
    provider: entry.provider,
    accountLabel: entry.accountLabel,
    accessMode: entry.accessMode,
    dailyLimit: entry.dailyLimit,
    usedToday: apiKeyUsesToday(entry.usage, now),
    ...(entry.scope && entry.scope.kind !== 'global' ? { scope: entry.scope } : {})
  }
}

export function buildCliVaultApprovalPrompt(
  entry: CliVaultEntry,
  binary: string,
  args: readonly string[],
  classification: 'readonly' | 'mutating',
  audited: BrowserPasswordAgentAuditCaller
): AgentSecretPrompt {
  const who = audited.kind === 'bot' ? `Bot (${audited.id ?? 'unknown'})` : 'An agent'
  const cmdText = formatCliCommandForApproval(binary, args)
  const riskLabel =
    classification === 'readonly' ? 'Read-only CLI command' : 'Mutating / privileged CLI command'
  return {
    touchIdReason: null,
    dialog: {
      type: 'question',
      title: `Allow ${entry.provider.toUpperCase()} CLI command?`,
      message: `${who} wants to run a ${riskLabel.toLowerCase()} with vaulted profile "${entry.name}".`,
      detail: [
        `Profile: ${entry.name} (${entry.provider} · ${entry.accountLabel})`,
        `Command: ${cmdText}`,
        '',
        'Credentials stay sealed in Orca and are scrubbed from output. The agent never receives the raw token.'
      ].join('\n'),
      buttons: ['Deny', 'Allow'],
      defaultId: 0,
      cancelId: 0,
      noLink: true
    }
  }
}

function redactTruncatedSecretTail(text: string, secretValues: readonly string[]): string {
  const forms = apiKeyEchoForms(secretValues)
  let longestPrefix = 0
  for (const form of forms) {
    const maxLen = Math.min(form.length - 1, text.length)
    for (let len = maxLen; len >= 4 && len > longestPrefix; len -= 1) {
      if (text.endsWith(form.slice(0, len))) {
        longestPrefix = len
        break
      }
    }
  }
  return longestPrefix > 0 ? `${text.slice(0, -longestPrefix)}${API_KEY_REDACTED}` : text
}

export function scrubCliStreamBytes(
  bytes: Buffer,
  secretValues: readonly string[],
  truncated = false
): string {
  const scrubbed = redactKnownSecretValues(scrubApiKeyBytes(bytes, secretValues).toString('utf8'))
  return truncated ? redactTruncatedSecretTail(scrubbed, secretValues) : scrubbed
}
