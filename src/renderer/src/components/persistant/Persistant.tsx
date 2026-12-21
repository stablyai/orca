import { BookOpen } from 'lucide-react'
import { useState, useEffect } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { recordedWorkspaceOwner } from '@/lib/workspace/ownership/recorded-workspace-owner'
import { workspaceOwnerKeys } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { createNonSecureContextUuid } from '../../../../shared/identifiers/non-secure-context-uuid'
import { Work } from './Work'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipTrigger, TooltipContent } from '@/components/ui/tooltip'
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem
} from '@/components/ui/select'
import { storageKey, readBook, saveBook, selectItem, type Book } from './memory'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'

export type DraftTarget = { message: string | null; append: (summary: string) => boolean }
type Context = DraftTarget & {
  session: string
  name: string
  close: () => void
  runtimeTarget?: RuntimeClientTarget
}

export function Persistant({
  session,
  workspace,
  host,
  target,
  runtimeTarget
}: {
  session: string
  workspace: string
  host?: string | null
  target: DraftTarget
  runtimeTarget?: RuntimeClientTarget
}) {
  const t = useTranslate()
  const label = t('persistant.title', 'Work & memory')
  const [open, setOpen] = useState(false)
  const auth = useAppStoreKey('orcaProfileAuthStatus')
  const owner = useAppStoreFields(
    workspaceOwnerKeys,
    (s) => host ?? recordedWorkspaceOwner(s, workspace)
  )
  const name =
    auth?.activeProfileId && owner
      ? storageKey(
          auth.activeProfileId,
          auth.cloud?.userId ?? null,
          owner,
          workspace,
          auth.signInOrigin
        )
      : null
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button type="button" variant="pane-title" size="icon-xs" aria-label={label}>
              <BookOpen className="size-3" />
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={4}>
          {label}
        </TooltipContent>
      </Tooltip>
      <PopoverContent
        align="end"
        className="scrollbar-sleek max-h-[min(75vh,var(--radix-popover-content-available-height))] w-96 max-w-[90vw] overflow-y-auto p-3 text-sm"
      >
        {open &&
          (name ? (
            <LocalPanel
              key={JSON.stringify([name, session])}
              name={name}
              session={session}
              {...target}
              close={() => setOpen(false)}
              runtimeTarget={runtimeTarget}
            />
          ) : (
            t('persistant.identity', 'Waiting for profile and workspace host')
          ))}
      </PopoverContent>
    </Popover>
  )
}

function LocalPanel(props: Context) {
  const t = useTranslate()
  const [runtimeWorks, setRuntimeWorks] = useState<
    { id: string; title: string; state: string; ownerDispatchId: string | null }[]
  >([])
  useEffect(() => {
    if (!props.runtimeTarget) {
      return
    }
    let cancelled = false
    void callRuntimeRpc<{ works: typeof runtimeWorks }>(
      props.runtimeTarget,
      'orchestration.persistant.workList',
      undefined,
      { background: true }
    )
      .then((result) => {
        if (!cancelled) {
          setRuntimeWorks(result.works)
        }
      })
      .catch(() => {
        if (!cancelled) {
          setRuntimeWorks([])
        }
      })
    return () => {
      cancelled = true
    }
  }, [props.runtimeTarget])
  const [snapshot, setSnapshot] = useState(() => {
    try {
      const raw = localStorage.getItem(props.name)
      return { raw, data: readBook(raw) }
    } catch {
      return null
    }
  })
  const [error, setError] = useState(false)
  useEffect(() => {
    function refresh() {
      try {
        const raw = localStorage.getItem(props.name)
        const data = readBook(raw)
        setSnapshot((old) => (old?.raw === raw ? old : { raw, data }))
      } catch {
        setError(true)
      }
    }
    window.addEventListener('persistant-update', refresh)
    window.addEventListener('storage', refresh)
    return () => {
      window.removeEventListener('persistant-update', refresh)
      window.removeEventListener('storage', refresh)
    }
  }, [props.name])
  const failure = t(
    'persistant.failure',
    'Cannot safely access local records. Reopen and check storage.'
  )
  if (!snapshot) {
    return <p role="alert">{failure}</p>
  }
  function commit(change: (data: Book) => void) {
    if (!snapshot) {
      return false
    }
    try {
      const data = structuredClone(snapshot.data)
      change(data)
      const raw = saveBook(localStorage, props.name, snapshot.raw, data)
      setSnapshot({ raw, data })
      window.dispatchEvent(new CustomEvent('persistant-update', { detail: props.name }))
      return true
    } catch {
      setError(true)
      return false
    }
  }
  return (
    <>
      {runtimeWorks.length > 0 && (
        <section className="space-y-1 rounded border p-2 text-xs" aria-label="Runtime work">
          <p className="font-medium">Runtime work</p>
          {runtimeWorks.map((item) => (
            <div key={item.id} className="flex items-center justify-between gap-2">
              <span className="truncate">{item.title}</span>
              <span className="text-muted-foreground">{item.state}</span>
            </div>
          ))}
        </section>
      )}
      {error && (
        <p role="alert" className="text-destructive">
          {failure}
        </p>
      )}
      <MemoryPanel
        {...props}
        data={snapshot.data}
        commit={commit}
        append={(summary) => {
          try {
            if (localStorage.getItem(props.name) === snapshot.raw) {
              return props.append(summary)
            }
          } catch {}
          setError(true)
          return false
        }}
      />
    </>
  )
}

export type PanelProps = Context & { data: Book; commit: (change: (data: Book) => void) => boolean }

export function MemoryPanel(props: PanelProps) {
  const { session, data, commit } = props
  const t = useTranslate()
  const pointer = data.sessions.find((s) => s.id === session)
  const work = data.items.find((w) => w.id === pointer?.current)
  const temporary = t('persistant.temporary', 'Temporary')
  const [adding, setAdding] = useState(false)
  return (
    <div className="space-y-3 text-sm">
      <h2 className="font-semibold">{t('persistant.title', 'Work & memory')}</h2>
      <p className="text-xs text-muted-foreground">
        {t('persistant.detected', '已根据本机聊天自动整理。切换或纠错不会改变任务和授权。')}
      </p>
      <label className="flex gap-2 text-xs">
        <input
          type="checkbox"
          checked={!data.paused}
          onChange={() =>
            commit((d) => {
              d.paused = !d.paused
            })
          }
        />
        {t('persistant.auto', '自动整理本工作区的对话摘要与协作提示')}
      </label>
      {!data.paused && !work && !adding && (
        <p className="text-xs text-muted-foreground">
          {t('persistant.waiting', '正在关注聊天，识别到明确项目后会自动整理事项。')}
        </p>
      )}
      <div className="flex gap-2">
        {data.items.length > 0 && (
          <Select
            value={work?.id ?? ''}
            onValueChange={(id) => {
              if (commit((d) => selectItem(d, session, id))) {
                setAdding(false)
              }
            }}
          >
            <SelectTrigger className="min-w-0 flex-1">
              <SelectValue placeholder={t('persistant.pick', 'Resume work')} />
            </SelectTrigger>
            <SelectContent>
              {data.items.map((w) => (
                <SelectItem key={w.id} value={w.id}>
                  {w.project ?? temporary} · {w.goal}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}

        <Button size="sm" variant="outline" onClick={() => setAdding(!adding)}>
          {adding ? t('persistant.cancel', 'Cancel') : t('persistant.new', 'New item')}
        </Button>
      </div>
      {adding ? (
        <form
          className="space-y-2"
          onSubmit={(event) => {
            event.preventDefault()
            const f = new FormData(event.currentTarget)
            const project = String(f.get('project')).trim() || null
            const goal = String(f.get('goal')).trim()
            if (!goal) {
              return
            }
            const id = createNonSecureContextUuid()
            if (
              commit((d) => {
                d.items.push({
                  id,
                  project,
                  goal,
                  stage: '',
                  result: '',
                  next: '',
                  tasks: '',
                  evidence: '',
                  learning: false,
                  choices: []
                })
                selectItem(d, session, id)
              })
            ) {
              setAdding(false)
            }
          }}
        >
          <label className="block">
            {t('persistant.projectField', 'Project (reuse by name, blank for temporary)')}
            <Input name="project" list={`projects-${session}`} />
          </label>
          <datalist id={`projects-${session}`}>
            {Array.from(new Set(data.items.map((w) => w.project))).map(
              (p) => p && <option key={p} value={p} />
            )}
          </datalist>
          <label className="block">
            {t('persistant.goal', 'Goal')}
            <Input name="goal" required pattern=".*\S.*" />
          </label>
          <Button type="submit" size="sm">
            {t('persistant.create', 'Create and switch')}
          </Button>
        </form>
      ) : (
        work && <Work key={work.id} {...props} work={work} />
      )}
    </div>
  )
}
