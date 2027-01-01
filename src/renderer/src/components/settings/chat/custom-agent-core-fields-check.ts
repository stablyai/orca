// @protected-copy: these messages appear inside the security-surface custom agent dialogs.
import {
  isReservedCustomAcpAgentId,
  isValidCustomAcpAgentId,
  parseCustomAcpEnvText
} from '#shared/acp/custom-acp-agents'
import type { Translate } from '@/i18n/use-translate'

/** The rules both custom agent forms share; the environment comes back parsed. */
export function checkCustomAgentCoreFields(
  { name, id, command, envText }: { name: string; id: string; command: string; envText: string },
  otherIds: readonly string[],
  t: Translate
): { ok: true; env: Record<string, string> } | { ok: false; error: string } {
  if (!name) {
    return {
      ok: false,
      error: t('settings.chat.customAcp.errorName', 'Enter a display name for this agent.')
    }
  }
  if (!id) {
    return {
      ok: false,
      error: t('settings.chat.customAcp.errorIdRequired', 'Enter an identifier for this agent.')
    }
  }
  if (isReservedCustomAcpAgentId(id)) {
    return {
      ok: false,
      error: t(
        'settings.chat.customAcp.errorIdReserved',
        '“{{id}}” is reserved for a built-in agent. Choose another id.',
        { id }
      )
    }
  }
  if (!isValidCustomAcpAgentId(id)) {
    return {
      ok: false,
      error: t(
        'settings.chat.customAcp.errorIdFormat',
        'Id must start with a letter and use only letters, digits, hyphens, or underscores.'
      )
    }
  }
  if (otherIds.includes(id)) {
    return {
      ok: false,
      error: t(
        'settings.chat.customAcp.errorIdDuplicate',
        'An agent with id “{{id}}” already exists.',
        { id }
      )
    }
  }
  if (!command) {
    return {
      ok: false,
      error: t('settings.chat.customAcp.errorCommand', 'Enter the executable or path to launch.')
    }
  }

  const { env, invalidLines } = parseCustomAcpEnvText(envText)
  if (invalidLines.length > 0) {
    return {
      ok: false,
      error: t(
        'settings.chat.customAcp.errorEnv',
        'Invalid environment variable line: {{line}}. Use KEY=value.',
        { line: invalidLines[0] }
      )
    }
  }
  return { ok: true, env }
}
