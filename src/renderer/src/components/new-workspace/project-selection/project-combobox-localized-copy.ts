import { translate } from '@/i18n/i18n'

// Option details stay English where they are built, because sorting and search read them.
const HOSTS_CONFIGURED_DETAIL = /^(\d+) hosts configured$/

export function translateProjectOptionDetail(detail: string): string {
  if (detail === 'Project') {
    return translate('auto.components.new.workspace.ProjectCombobox.projectDetail', 'Project')
  }
  const hostCount = HOSTS_CONFIGURED_DETAIL.exec(detail)?.[1]
  return hostCount
    ? translate(
        'auto.components.new.workspace.ProjectCombobox.hostsConfigured',
        '{{count}} hosts configured',
        { count: Number(hostCount), defaultValue_one: '{{count}} host configured' }
      )
    : detail
}
