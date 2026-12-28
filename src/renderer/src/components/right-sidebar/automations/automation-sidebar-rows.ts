export type AutomationSidebarRow<R> = {
  key: string
  name: string
  enabled: boolean
  hostLabel: string
  row: R
}

type SidebarSourceItem<R> =
  | { kind: 'local'; name: string; enabled: boolean; row: R & { hostLabel: string } }
  | { kind: 'external' }

/** The sidebar edits only Orca's own automations; external-manager rows stay on the Automations page. */
export function automationSidebarRows<R extends { key: string }>(
  items: readonly SidebarSourceItem<R>[]
): AutomationSidebarRow<R>[] {
  const rows: AutomationSidebarRow<R>[] = []
  for (const item of items) {
    if (item.kind === 'local') {
      rows.push({
        key: item.row.key,
        name: item.name,
        enabled: item.enabled,
        hostLabel: item.row.hostLabel,
        row: item.row
      })
    }
  }
  return rows
}
