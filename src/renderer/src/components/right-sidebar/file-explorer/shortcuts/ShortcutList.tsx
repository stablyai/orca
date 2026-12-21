import { useState } from 'react'
import { ChevronDown, ChevronRight, File, Folder, FolderPlus, X } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { toggleShortcut, type Shortcut, type Shortcuts } from './shortcuts'
import { Button } from '@/components/ui/button'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  Select,
  SelectTrigger,
  SelectContent,
  SelectValue,
  SelectItem
} from '@/components/ui/select'
export function ShortcutList({
  project,
  automatic,
  state,
  save,
  activate
}: {
  project?: string | null
  automatic: Shortcuts['groups']
  state: Shortcuts
  save: (next: Shortcuts) => boolean
  activate: (item: Shortcut, button: HTMLButtonElement) => Promise<boolean>
}) {
  const t = useTranslate()
  const [creating, setCreating] = useState(false)
  const [draft, setDraft] = useState('')
  const [pending, setPending] = useState<string | null>(null)
  const [missing, setMissing] = useState<string | null>(null)
  const autoLabel = t('explorer.shortcuts.automatic', 'Auto')
  const following =
    (state.automatic === undefined && !state.selected && !state.groups[0].items.length) ||
    state.automatic === '/'
  const matched = project ? automatic.find((g) => g.name === project) : automatic[0]
  const auto = following ? matched : automatic.find((g) => g.name === state.automatic)
  const current =
    auto ?? state.groups.find((group) => group.name === state.selected) ?? state.groups[0]
  const name = draft.trim()
  const pinned = t('explorer.shortcuts.pinned', 'Pinned')
  const duplicate = !!name && (name === pinned || state.groups.some((group) => group.name === name))
  const create = t('explorer.shortcuts.new', 'New collection')
  const hidden = state.hidden ?? []
  const items = auto ? current.items.filter((item) => !hidden.includes(item.path)) : current.items
  const remove = auto
    ? t('explorer.shortcuts.hideAuto', 'Hide this path')
    : current.name
      ? t('explorer.shortcuts.remove', 'Remove from collection')
      : t('explorer.shortcuts.unpin', 'Unpin')
  return (
    <section
      data-ignore-file-explorer-keys="true"
      className="scrollbar-sleek max-h-[35%] shrink-0 overflow-y-auto border-b px-2 py-1 text-xs"
    >
      <div className="flex items-center gap-1">
        <Button
          variant="ghost-inset"
          size="icon-xs"
          aria-label={current.name || pinned}
          aria-expanded={!state.collapsed}
          onClick={() => save({ ...state, collapsed: !state.collapsed })}
        >
          {state.collapsed ? <ChevronRight /> : <ChevronDown />}
        </Button>
        <Select
          value={
            following && automatic.length
              ? 'follow'
              : auto
                ? `auto:${auto.name}`
                : `group:${current.name}`
          }
          onValueChange={(value) =>
            save({
              ...state,
              ...(value === 'follow'
                ? { automatic: '/', selected: '' }
                : value.startsWith('auto:')
                  ? { automatic: value.slice(5) }
                  : { automatic: '', selected: value.slice(6) }),
              collapsed: false
            })
          }
        >
          <SelectTrigger
            className="min-w-0 flex-1"
            size="xs"
            aria-label={t('explorer.shortcuts.collections', 'Collections')}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {automatic.length > 0 && (
              <SelectItem value="follow">
                {t('explorer.shortcuts.follow', 'Follow chat')} · {matched?.name ?? pinned}
              </SelectItem>
            )}
            {automatic.map((group) => (
              <SelectItem key={`auto:${group.name}`} value={`auto:${group.name}`}>
                {group.name} · {autoLabel} (
                {group.items.filter((item) => !hidden.includes(item.path)).length})
              </SelectItem>
            ))}
            {state.groups.map((group) => (
              <SelectItem key={group.name} value={`group:${group.name}`}>
                {group.name || pinned} ({group.items.length})
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Popover
          open={creating}
          onOpenChange={(value) => {
            setCreating(value)
            setDraft('')
          }}
        >
          <Tooltip>
            <TooltipTrigger asChild>
              <PopoverTrigger asChild>
                <Button variant="ghost-inset" size="icon-xs" aria-label={create}>
                  <FolderPlus />
                </Button>
              </PopoverTrigger>
            </TooltipTrigger>
            <TooltipContent>{create}</TooltipContent>
          </Tooltip>
          <PopoverContent className="w-64" data-ignore-file-explorer-keys="true">
            <form
              className="flex flex-col gap-2"
              onSubmit={(event) => {
                event.preventDefault()
                if (
                  name &&
                  !duplicate &&
                  save({
                    ...state,
                    automatic: '',
                    selected: name,
                    collapsed: false,
                    groups: [...state.groups, { name, items: [] }]
                  })
                ) {
                  setCreating(false)
                }
              }}
            >
              <Input
                aria-label={create}
                placeholder={create}
                value={draft}
                maxLength={64}
                aria-invalid={duplicate}
                onChange={(e) => setDraft(e.target.value)}
              />
              {duplicate && (
                <span className="text-xs text-destructive">
                  {t('explorer.shortcuts.duplicate', 'Name already in use')}
                </span>
              )}
              <Button size="sm" disabled={!name || duplicate} type="submit">
                {t('explorer.shortcuts.create', 'Create')}
              </Button>
            </form>
          </PopoverContent>
        </Popover>
      </div>
      {!state.collapsed && auto && items.length < current.items.length && (
        <Button
          variant="ghost"
          size="xs"
          onClick={() =>
            save({
              ...state,
              hidden: hidden.filter((path) => !current.items.some((item) => item.path === path))
            })
          }
        >
          {t('explorer.shortcuts.restoreAuto', 'Restore hidden paths')}
        </Button>
      )}
      {!state.collapsed && !auto && items.length === 0 && (
        <p className="px-2 py-1 text-muted-foreground">
          {t('explorer.shortcuts.hint', 'Right-click a file or folder to add it.')}
          {current.name && (
            <Button
              size="xs"
              variant="ghost"
              onClick={() =>
                save({
                  ...state,
                  groups: state.groups.filter((group) => group !== current),
                  selected: ''
                })
              }
            >
              {t('explorer.shortcuts.removeEmpty', 'Remove empty collection')}
            </Button>
          )}
        </p>
      )}
      {!state.collapsed &&
        items.map((item) => (
          <div key={item.path}>
            <div className="flex items-center">
              <Button
                variant="ghost-inset"
                size="xs"
                className="min-w-0 flex-1 justify-start"
                title={item.path}
                aria-disabled={pending !== null}
                onClick={async (event) => {
                  if (pending !== null) {
                    return
                  }
                  setPending(item.path)
                  setMissing(null)
                  try {
                    if (!(await activate(item, event.currentTarget))) {
                      setMissing(item.path)
                    }
                  } catch {
                    setMissing(item.path)
                  } finally {
                    setPending(null)
                  }
                }}
              >
                {pending === item.path ? (
                  <LoadingSpinner className="size-3" />
                ) : item.directory ? (
                  <Folder />
                ) : (
                  <File />
                )}
                <span className="truncate" dir="auto">
                  {item.path}
                </span>
              </Button>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost-inset"
                    size="icon-xs"
                    aria-label={remove}
                    onClick={() =>
                      save(
                        auto
                          ? { ...state, hidden: [...hidden, item.path] }
                          : toggleShortcut(state, current.name, item)
                      )
                    }
                  >
                    <X />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{remove}</TooltipContent>
              </Tooltip>
            </div>
            {missing === item.path && (
              <p role="status" className="px-2 text-destructive">
                {t('explorer.shortcuts.unavailable', 'Path unavailable or type changed')}
              </p>
            )}
          </div>
        ))}
    </section>
  )
}
