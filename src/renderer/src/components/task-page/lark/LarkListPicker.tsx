import { useCallback, useState } from 'react'
import { ChevronsUpDown, ListChecks } from 'lucide-react'
import { larkListGuid } from '#shared/work-items/lark-links'
import { Button } from '@/components/ui/button'
import { Command, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useTranslate } from '@/i18n/use-translate'
import { MoreLarkRows } from './LarkFeedback'
import { requestLark, useLarkPages } from './use-lark-tasks'

type Pick = { onPick: (guid: string) => void }

function Matches({ query, onPick }: Pick & { query: string }) {
  const t = useTranslate()
  const fetchPage = useCallback(
    (cursor?: string) => requestLark({ op: 'lists', query, cursor }),
    [query]
  )
  const page = useLarkPages(fetchPage, query ? 350 : 0)
  return (
    <>
      {page.items.map((list) => (
        <CommandItem key={list.guid} value={list.guid} onSelect={() => onPick(list.guid)}>
          <ListChecks className="size-4" />
          <span className="truncate">{list.name}</span>
        </CommandItem>
      ))}
      {!page.pending && !page.error && !page.items.length && (
        <p className="p-3 text-center text-xs text-muted-foreground">
          {t('larkTasks.noLists', 'No task lists found')}
        </p>
      )}
      <MoreLarkRows page={page} />
    </>
  )
}

function ListSearch({ onPick }: Pick) {
  const t = useTranslate()
  const [input, setInput] = useState('')
  const query = input.trim()
  const link = larkListGuid(query)
  return (
    <Command shouldFilter={false}>
      <CommandInput
        value={input}
        maxLength={200}
        onValueChange={setInput}
        placeholder={t('larkTasks.find', 'Search or paste a task list link')}
      />
      <CommandList>
        {link ? (
          <CommandItem value={link} onSelect={() => onPick(link)}>
            <ListChecks className="size-4" />
            {t('larkTasks.useLink', 'Use this task list')}
          </CommandItem>
        ) : query.includes('://') ? (
          <p className="p-3 text-xs text-muted-foreground">
            {t('larkTasks.invalid', 'Paste a Feishu or Lark task list link.')}
          </p>
        ) : (
          <Matches key={query} query={query} onPick={onPick} />
        )}
      </CommandList>
    </Command>
  )
}

export function LarkListPicker({ name, onPick }: Pick & { name?: string }) {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          size="toolbar"
          className="min-w-0 max-w-56"
          aria-label={t('larkTasks.pick', 'Choose task list')}
        >
          <span className="truncate">{name ?? t('larkTasks.pick', 'Choose task list')}</span>
          <ChevronsUpDown className="size-3.5 text-muted-foreground" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        tone="panel"
        className="w-80 max-w-(--radix-popover-content-available-width)"
      >
        <ListSearch
          onPick={(guid) => {
            setOpen(false)
            onPick(guid)
          }}
        />
      </PopoverContent>
    </Popover>
  )
}
