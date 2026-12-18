import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useState,
  type ReactNode
} from 'react'
import { Check, ChevronDown, ChevronRight, Ellipsis, FolderTree, Pin, Plus } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { sharedBotHostOf } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import { Badges, type Destination } from './Badges'
import type { Bot } from '../../../../../shared/bot-types'
import { Watch, read, save, type Publish } from './Watch'
import {
  empty,
  groupRows,
  inbox,
  ownerKey,
  removeFolder,
  restore,
  storageKey,
  toggle,
  type Folder,
  type Header,
  type Layout,
  type Notice
} from './model'

export type Entry = { id: string; kind: 'bot'; bot: Bot } | { id: string; kind: 'group' }
function owner(entry: Entry) {
  if (entry.kind === 'group') {
    return JSON.stringify(['room', entry.id])
  }
  const { hostId, id } = entry.bot
  return ownerKey(hostId, id, sharedBotHostOf(hostId))
}
type Controls = {
  layout: Layout
  change: (next: Layout) => void
  failed: boolean
  alerts: (keys: string[]) => Destination[]
}
const Context = createContext<Controls | null>(null)
const Current = createContext<string | null>(null)

export function useAtlas<T extends Entry>(
  available: boolean,
  saved: readonly T[],
  filtered: readonly T[],
  popped: ReadonlySet<string>
) {
  const [layout, set] = useState(() => (available ? restore(read(storageKey)) : empty))
  const [failed, setFailed] = useState(false)
  const [byKey, report] = useState(new Map<string, Notice[]>())
  const publish = useCallback<Publish>(
    (key, notices) =>
      report((prev) => {
        if (JSON.stringify(prev.get(key) ?? []) === JSON.stringify(notices)) {
          return prev
        }
        const next = new Map(prev)
        if (notices.length) {
          next.set(key, notices)
        } else {
          next.delete(key)
        }
        return next
      }),
    []
  )
  function change(next: Layout) {
    setFailed(!save(storageKey, JSON.stringify(next)))
    set(next)
  }
  const enabled = available && layout.enabled
  const visible = new Set(filtered.map((e) => e.id))
  const entries = enabled ? saved.filter((e) => visible.has(e.id)) : filtered
  const bots = new Map<string, Bot>()
  if (enabled) {
    for (const e of entries) {
      if (e.kind === 'bot' && !popped.has(e.id) && !bots.has(owner(e))) {
        bots.set(owner(e), e.bot)
      }
    }
  }
  function alerts(keys: string[]) {
    return keys.flatMap((key) => {
      const bot = bots.get(key)
      return bot ? (byKey.get(key) ?? []).map((n) => ({ ...n, bot })) : []
    })
  }
  const controls = { layout, change, alerts, failed }
  const rows = enabled ? groupRows(layout, entries, owner) : entries
  const listed = !enabled ? filtered : rows.filter((e): e is T => e.kind !== 'atlas')
  return {
    enabled,
    listed,
    rows,
    context: enabled ? controls : null,
    watchers: [...bots].map(([id, bot]) => <Watch key={id} id={id} bot={bot} publish={publish} />),
    header: (collapsed: boolean) =>
      available ? (
        <AtlasHeader controls={controls} collapsed={collapsed} ids={[...bots.keys()]} />
      ) : null,
    wrap: (entry: T, row: ReactNode) => {
      const key = enabled ? owner(entry) : null
      return <Current.Provider value={key}>{row}</Current.Provider>
    },
    reveal: (key?: string) => {
      if (!key || !enabled) {
        return
      }
      const entry = entries.find((e) => e.id === key)
      if (!entry) {
        return
      }
      const id = layout.assignments[owner(entry)] ?? inbox.id
      const parent = layout.folders.find((f) => f.id === id)?.parent
      const folded = layout.folded.filter((k) => k !== id && k !== parent)
      if (folded.length !== layout.folded.length) {
        change({ ...layout, folded })
      }
    }
  }
}
export const AtlasProvider = Context.Provider

const iconClass =
  'relative inline-flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-sidebar-accent hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring'
const action =
  'flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-sidebar-accent focus-visible:ring-1 focus-visible:ring-ring'
function AtlasHeader({
  collapsed,
  ids,
  controls
}: {
  collapsed: boolean
  ids: string[]
  controls: Controls
}) {
  const { layout, change, alerts, failed } = controls
  const label = layout.enabled ? '关闭 Bot Atlas 分组' : '开启 Bot Atlas 分组'
  return (
    <span className="relative flex shrink-0 items-center gap-0.5">
      <button
        type="button"
        className={iconClass}
        aria-label={label}
        title={label}
        aria-pressed={layout.enabled}
        onClick={() => change({ ...layout, enabled: !layout.enabled })}
      >
        <FolderTree size={14} className={layout.enabled ? 'text-foreground' : ''} />
      </button>
      {failed && <span title="无法写入本地存储">!</span>}
      {layout.enabled && collapsed && <Badges items={alerts(ids)} />}
    </span>
  )
}

function Menu({ folder, entry, create }: { folder?: Folder; entry?: string; create?: boolean }) {
  const { layout, change } = useContext(Context)!
  const [open, setOpen] = useState(false)
  const [mode, setMode] = useState<'rename' | 'account' | 'delete' | null>(null)
  const key = entry ?? folder?.id ?? ''
  const label = create ? '新建业务' : folder ? '管理分组' : '移动或置顶'
  const pinned = layout.pinned.includes(key)
  const roots = layout.folders.filter((f) => !f.parent)
  const choices = entry
    ? [inbox, ...roots.flatMap((r) => [r, ...layout.folders.filter((f) => f.parent === r.id)])]
    : roots
  function commit(next: Layout) {
    change(next)
    setOpen(false)
  }
  return (
    <span
      className="relative flex shrink-0"
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <Popover
        open={open}
        onOpenChange={(v) => {
          setMode(null)
          setOpen(v)
        }}
      >
        <PopoverTrigger asChild>
          <button type="button" className={iconClass} title={label} aria-label={label}>
            {create ? <Plus size={13} /> : <Ellipsis size={14} />}
          </button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-52">
          <div className="p-1 text-xs">
            {create || mode === 'rename' || mode === 'account' ? (
              <form
                className="flex flex-col gap-2 p-2"
                onSubmit={(e) => {
                  e.preventDefault()
                  const name = String(new FormData(e.currentTarget).get('name') ?? '').trim()
                  if (!name) {
                    return
                  }
                  const parent = mode === 'account' ? key : null
                  commit({
                    ...layout,
                    folded: layout.folded.filter((k) => k !== parent),
                    folders:
                      mode === 'rename'
                        ? layout.folders.map((f) => (f.id === key ? { ...f, name } : f))
                        : [
                            ...layout.folders,
                            { id: `folder:${createNonSecureContextUuid()}`, name, parent }
                          ]
                  })
                }}
              >
                <label>
                  {create ? '新建业务' : mode === 'account' ? '新建账号' : '重命名'}
                  <input
                    name="name"
                    required
                    maxLength={48}
                    defaultValue={mode === 'rename' ? folder?.name : ''}
                    className="mt-2 w-full rounded border bg-transparent p-1.5"
                  />
                </label>
                <button type="submit" className="rounded bg-primary p-1.5 text-primary-foreground">
                  保存
                </button>
              </form>
            ) : mode === 'delete' ? (
              <button className={action} onClick={() => commit(removeFolder(layout, key))}>
                确认移除分组及下级，保留所有 Bot
              </button>
            ) : (
              <>
                {folder && !folder.parent && (
                  <button className={action} onClick={() => setMode('account')}>
                    新建账号
                  </button>
                )}
                {folder && (
                  <button className={action} onClick={() => setMode('rename')}>
                    重命名
                  </button>
                )}
                <button
                  className={action}
                  onClick={() => commit({ ...layout, pinned: toggle(layout.pinned, key) })}
                >
                  {pinned ? '取消置顶' : '置顶'}
                </button>
                {(entry || folder?.parent) && (
                  <div className="mt-1 max-h-56 scrollbar-sleek overflow-y-auto border-t pt-1">
                    <div className="px-2 py-1 text-muted-foreground">移动到</div>
                    {choices.map((f) => (
                      <button
                        key={f.id}
                        className={action}
                        onClick={() => {
                          if (entry) {
                            commit({
                              ...layout,
                              assignments: { ...layout.assignments, [entry]: f.id }
                            })
                          } else {
                            commit({
                              ...layout,
                              folders: layout.folders.map((x) =>
                                x.id === key ? { ...x, parent: f.id } : x
                              )
                            })
                          }
                        }}
                      >
                        <span className="truncate">
                          {f.parent ? '　↳ ' : ''}
                          {f.name}
                        </span>
                        {(entry ? (layout.assignments[entry] ?? inbox.id) : folder?.parent) ===
                          f.id && <Check size={12} />}
                      </button>
                    ))}
                  </div>
                )}
                {folder && (
                  <button
                    className={`${action} text-destructive`}
                    onClick={() => setMode('delete')}
                  >
                    删除分组
                  </button>
                )}
              </>
            )}
          </div>
        </PopoverContent>
      </Popover>
    </span>
  )
}

export function AtlasFolder({ row }: { row: Header }) {
  const { layout, change, alerts } = useContext(Context)!
  const { id, folder, members } = row
  const folded = layout.folded.includes(id)
  return (
    <div
      className="flex h-7 items-center gap-1 px-1 text-xs text-muted-foreground"
      style={{ paddingLeft: folder.parent ? 18 : 4 }}
    >
      <button
        type="button"
        aria-expanded={!folded}
        className="flex min-w-0 flex-1 items-center gap-1 rounded py-1 hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring"
        onClick={() => change({ ...layout, folded: toggle(layout.folded, id) })}
      >
        {folded ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
        <span className="truncate font-medium">{folder.name}</span>
        <span className="text-[10px] tabular-nums">{members.length}</span>
        {layout.pinned.includes(id) && <Pin size={11} />}
      </button>
      {folded && <Badges items={alerts(members)} />}
      {id === inbox.id ? <Menu create /> : <Menu folder={folder} />}
    </div>
  )
}

export function AtlasActions({ expanded, chatIds }: { expanded?: boolean; chatIds?: string[] }) {
  const ctx = useContext(Context)
  const id = useContext(Current)
  if (!ctx || !id) {
    return null
  }
  const items = ctx.alerts([id])
  if (chatIds) {
    return <Badges items={items.filter((n) => chatIds.includes(n.chatId))} />
  }
  return (
    <>
      {ctx.layout.pinned.includes(id) && <Pin size={11} />}
      {!expanded && <Badges items={items} />}
      <Menu entry={id} />
    </>
  )
}

// A live-state change must not move a chat away from a user's pointer.
export function useAtlasOrder<T extends { chat: { chatId: string } }>(views: T[]) {
  const enabled = !!useContext(Context)
  const [order, setOrder] = useState<string[]>([])
  const ids = new Set(enabled ? views.map((v) => v.chat.chatId) : [])
  const next = order.filter((id) => ids.delete(id)).concat([...ids])
  const positions = new Map(next.map((id, index) => [id, index]))
  useLayoutEffect(() => {
    if (next.length !== order.length || next.some((id, i) => order[i] !== id)) {
      setOrder(next)
    }
  }, [enabled, next, order])
  return enabled
    ? views.toSorted((a, b) => positions.get(a.chat.chatId)! - positions.get(b.chat.chatId)!)
    : views
}
