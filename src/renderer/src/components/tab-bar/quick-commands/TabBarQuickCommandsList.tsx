import { Fragment, useCallback, useLayoutEffect, useState, type RefObject } from 'react'
import { CommandList, CommandSeparator } from '@/components/ui/command'
import { VirtualizedList } from '@/components/ui/virtualized-list'
import type { HostedTerminalQuickCommand } from '@/lib/terminal/quick-commands/use-terminal-quick-command-hosts'
import { useTranslate } from '@/i18n/use-translate'

export function TabBarQuickCommandsList({
  commands,
  firstGlobalCommand,
  selectedKey,
  query,
  commandListRef,
  renderCommand
}: {
  commands: readonly HostedTerminalQuickCommand[]
  firstGlobalCommand: HostedTerminalQuickCommand | undefined
  selectedKey: string
  query: string
  commandListRef: RefObject<HTMLDivElement | null>
  renderCommand: (entry: HostedTerminalQuickCommand) => React.JSX.Element
}): React.JSX.Element {
  const t = useTranslate()
  const [scrollElement, setScrollElement] = useState<HTMLDivElement | null>(null)
  const attachList = useCallback(
    (element: HTMLDivElement | null): void => {
      commandListRef.current = element
      setScrollElement(element)
    },
    [commandListRef]
  )

  const commandCount = commands.length
  // Why: reveal the Enter target on open, search and late host loads, but not on hover, which must not steal the user's scroll.
  useLayoutEffect(() => {
    scrollElement
      ?.querySelector('[role="option"][aria-selected="true"]')
      ?.scrollIntoView({ block: 'nearest' })
  }, [scrollElement, query, commandCount])

  return (
    <CommandList ref={attachList} className="max-h-72">
      <div className="py-1">
        {commands.length === 0 ? (
          <div className="py-4 text-center text-2xs">
            {query.trim()
              ? t(
                  'auto.components.tab.bar.TabBarQuickCommandsButton.b4e7f9a2c1',
                  'No commands match'
                )
              : t('auto.components.tab.bar.TabBarQuickCommandsButton.20bbd75896', 'No commands')}
          </div>
        ) : null}
        <VirtualizedList
          rows={commands}
          getRowKey={(entry) => entry.key}
          scrollElement={scrollElement}
          estimateRowHeightPx={56}
          activeRowKey={selectedKey}
          minimumRows={10}
          renderRow={(entry) => (
            <Fragment key={entry.key}>
              {entry === firstGlobalCommand ? <CommandSeparator className="my-1" /> : null}
              {renderCommand(entry)}
            </Fragment>
          )}
        />
      </div>
    </CommandList>
  )
}
