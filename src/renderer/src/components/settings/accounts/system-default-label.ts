import type { Translate } from '@/i18n/use-translate'

/** The login an OpenCode or Devin profile falls back to; Codex and Claude name theirs after the CLI. */
export function systemDefaultLabel(t: Translate): string {
  return t('accounts.managedData.system', 'System default')
}
