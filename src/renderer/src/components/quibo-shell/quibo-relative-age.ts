import type { Translate } from '@/i18n/use-translate'

export function relativeAge(t: Translate, iso: string): string {
  const ms = Date.now() - Date.parse(iso)
  if (!Number.isFinite(ms) || ms < 60_000) {
    return t('quibo.shell.age.justNow', 'just now')
  }
  const mins = Math.round(ms / 60_000)
  if (mins < 60) {
    return t('quibo.shell.age.minutes', '{{value}}m ago', { value: mins })
  }
  const hrs = Math.round(mins / 60)
  if (hrs < 24) {
    return t('quibo.shell.age.hours', '{{value}}h ago', { value: hrs })
  }
  return t('quibo.shell.age.days', '{{value}}d ago', { value: Math.round(hrs / 24) })
}
