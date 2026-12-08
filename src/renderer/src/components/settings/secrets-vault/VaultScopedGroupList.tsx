import { useMemo, useState } from 'react'
import { ChevronDown, ChevronRight, Folder, FolderKanban, Globe } from 'lucide-react'
import {
  GLOBAL_VAULT_SCOPE,
  vaultScopeDisplayLabel,
  vaultScopeGroupKey,
  vaultScopeSortOrder,
  type VaultScope
} from '../../../../../shared/agent-secrets/vault-scope'
import { SettingsBadge } from '../form-controls/SettingsFormControls'

type ScopedItem = {
  id: string
  scope?: VaultScope
}

type VaultScopedGroupListProps<T extends ScopedItem> = {
  items: readonly T[]
  renderItem: (item: T) => React.ReactNode
}

function ScopeIcon({ scope }: { scope: VaultScope }): React.JSX.Element {
  if (scope.kind === 'project') {
    return <FolderKanban className="size-3.5 shrink-0 text-muted-foreground" />
  }
  if (scope.kind === 'folder') {
    return <Folder className="size-3.5 shrink-0 text-muted-foreground" />
  }
  return <Globe className="size-3.5 shrink-0 text-muted-foreground" />
}

export function VaultScopedGroupList<T extends ScopedItem>({
  items,
  renderItem
}: VaultScopedGroupListProps<T>): React.JSX.Element {
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set())

  const groups = useMemo(() => {
    const map = new Map<string, { key: string; scope: VaultScope; label: string; items: T[] }>()
    for (const item of items) {
      const scope = item.scope ?? GLOBAL_VAULT_SCOPE
      const key = vaultScopeGroupKey(scope)
      const existing = map.get(key)
      if (existing) {
        existing.items.push(item)
      } else {
        map.set(key, { key, scope, label: vaultScopeDisplayLabel(scope), items: [item] })
      }
    }
    return [...map.values()].toSorted((a, b) => {
      const orderDiff = vaultScopeSortOrder(a.scope) - vaultScopeSortOrder(b.scope)
      return orderDiff !== 0 ? orderDiff : a.label.localeCompare(b.label)
    })
  }, [items])

  const toggleGroup = (key: string): void => {
    setCollapsed((prev) => {
      const next = new Set(prev)
      if (next.has(key)) {
        next.delete(key)
      } else {
        next.add(key)
      }
      return next
    })
  }

  return (
    <div className="space-y-2.5">
      {groups.map((group) => {
        const isOpen = !collapsed.has(group.key)
        return (
          <div key={group.key} className="rounded-md border border-border/60 bg-card/30">
            <button
              type="button"
              className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left"
              onClick={() => toggleGroup(group.key)}
            >
              <div className="flex min-w-0 items-center gap-2">
                {isOpen ? (
                  <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
                ) : (
                  <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
                )}
                <ScopeIcon scope={group.scope} />
                <span className="truncate text-xs font-medium text-foreground">{group.label}</span>
                <SettingsBadge tone="muted">{group.items.length}</SettingsBadge>
              </div>
            </button>
            {isOpen ? (
              <ul className="divide-y divide-border/60 border-t border-border/50">
                {group.items.map((item) => renderItem(item))}
              </ul>
            ) : null}
          </div>
        )
      })}
    </div>
  )
}
