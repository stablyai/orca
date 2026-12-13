import React from 'react'
import { CommandEmpty, CommandItem } from '@/components/ui/command'
import { useTranslate } from '@/i18n/use-translate'
import type { DocumentSymbolKindName } from '@/lib/editor/navigation/tree-sitter-document-queries'
import type { WorkspaceSymbolHit } from '@/lib/editor/navigation/workspace-symbol-resolver'

const KIND_BADGE: Record<DocumentSymbolKindName, string> = {
  function: 'fn',
  method: 'method',
  class: 'class',
  interface: 'iface',
  enum: 'enum',
  struct: 'struct',
  type: 'type',
  module: 'mod',
  property: 'prop',
  constant: 'const',
  variable: 'var'
}

export function workspaceSymbolItemValue(hit: WorkspaceSymbolHit): string {
  return `${hit.relativePath}:${hit.line}:${hit.column}:${hit.name}`
}

export function QuickOpenWorkspaceSymbolsList({
  query,
  symbols,
  loading,
  error,
  disabled,
  onSelectSymbol
}: {
  query: string
  symbols: readonly WorkspaceSymbolHit[]
  loading: boolean
  error: string | null
  disabled: boolean
  onSelectSymbol: (hit: WorkspaceSymbolHit) => void
}): React.JSX.Element {
  const t = useTranslate()

  if (query.trim().length < 2) {
    return (
      <div className="py-6 text-center text-sm text-muted-foreground">
        {t(
          'quickOpen.workspaceSymbolsPrompt',
          'Type at least 2 characters after # to search symbols across the workspace.'
        )}
      </div>
    )
  }

  if (error) {
    return (
      <div className="px-4 py-6 text-center text-sm text-muted-foreground whitespace-pre-wrap">
        {error}
      </div>
    )
  }

  if (loading) {
    return (
      <div className="py-6 text-center text-sm text-muted-foreground">
        {t('quickOpen.workspaceSymbolsLoading', 'Searching symbols...')}
      </div>
    )
  }

  if (symbols.length === 0) {
    return (
      <CommandEmpty>{t('quickOpen.workspaceSymbolsEmpty', 'No matching symbols.')}</CommandEmpty>
    )
  }

  return (
    <>
      {symbols.map((hit) => {
        const value = workspaceSymbolItemValue(hit)
        return (
          <CommandItem
            key={value}
            value={value}
            onSelect={() => onSelectSymbol(hit)}
            disabled={disabled}
            className="min-w-0 !p-0"
          >
            <div className="flex w-full min-w-0 items-center gap-2 px-3 py-1">
              <span className="shrink-0 rounded border border-border/60 bg-muted/50 px-1.5 py-0.5 font-mono text-[10px] leading-none text-muted-foreground">
                {KIND_BADGE[hit.kind]}
              </span>
              <span className="min-w-0 shrink-0 truncate font-medium text-foreground">
                {hit.name}
              </span>
              <span className="min-w-0 truncate text-xs text-muted-foreground">
                {hit.relativePath}:{hit.line}
              </span>
            </div>
          </CommandItem>
        )
      })}
    </>
  )
}
