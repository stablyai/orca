import copy from '@/i18n/quibo/sign-out-protected-copy.json'

/**
 * The sign-out confirmation's text. It is outside the translation catalogs, so no language pack can
 * reword what is removed.
 */
export function signOutCopy(
  key: keyof typeof copy,
  values: Readonly<Record<string, string>> = {}
): string {
  return copy[key].replace(/\{\{(\w+)\}\}/g, (slot, name: string) => values[name] ?? slot)
}
