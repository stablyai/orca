import { useState } from 'react'
import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors
} from '@dnd-kit/core'
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy
} from '@dnd-kit/sortable'
import { Plus, RefreshCw } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { directRouteCopy } from '../../../../../../shared/remote-runtime/routes/direct-route-copy'
import type { RouteCommand } from '../../../../../../shared/remote-runtime/routes/route-commands'
import type {
  RouteEdit,
  RouteNotice,
  RouteProblem,
  RouteSnapshot
} from '../../../../../../shared/remote-runtime/routes/route-preferences'
import { Button } from '../../../ui/button'
import { Input } from '../../../ui/input'
import { LoadingSpinner } from '../../../ui/LoadingSpinner'
import { ServerRouteRow } from './server-route-row'
import type { RouteAction } from './use-server-routes'

type Editor =
  | { kind: 'save'; id?: string; address: string }
  | { kind: 'remove'; id: string; address: string }

export function ServerRoutes({
  snapshot,
  busy,
  run
}: {
  snapshot: RouteSnapshot
  busy: boolean
  run: RouteAction
}): React.JSX.Element {
  const copy = directRouteCopy(useTranslate())
  const [editor, setEditor] = useState<Editor | null>(null)
  const [problem, setProblem] = useState<RouteProblem>()
  const [notice, setNotice] = useState<RouteNotice>()
  const controlsLocked = busy || editor !== null
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  )
  const ids = snapshot.routes.map((r) => r.id)
  const begin = (next: Editor | null): void => {
    setEditor(next)
    setProblem(undefined)
    setNotice(undefined)
  }
  const execute = async (command: RouteCommand): Promise<void> => {
    setProblem(undefined)
    setNotice(undefined)
    const reply = await run(command)
    if (reply.ok) {
      setEditor(null)
      setNotice(reply.notice)
    } else {
      setProblem(reply.problem)
    }
  }
  const edit = (change: RouteEdit): void => {
    void execute({ kind: 'mutateRoutes', edit: change, revision: snapshot.revision })
  }
  const move = (from: number, to: number): void => {
    if (!controlsLocked && from >= 0 && to >= 0 && from !== to && to < ids.length) {
      edit({ kind: 'reorder', ids: arrayMove(ids, from, to) })
    }
  }
  const resume = (): void => edit({ kind: 'pin', id: null })
  return (
    <section className="min-w-0 space-y-1.5 border-t border-border pt-2" aria-label={copy.title}>
      <div className="flex flex-wrap items-center gap-1">
        <h4 className="mr-auto font-medium text-foreground">{copy.title}</h4>
        {busy && <LoadingSpinner className="size-3.5" />}
        <Button
          variant="ghost"
          size="icon-xs"
          title={copy.refresh}
          aria-label={copy.refresh}
          disabled={controlsLocked}
          onClick={() => void execute({ kind: 'refreshRoutes' })}
        >
          <RefreshCw />
        </Button>
        <Button
          variant="outline"
          size="xs"
          disabled={controlsLocked}
          onClick={() => begin({ kind: 'save', address: '' })}
        >
          <Plus />
          {copy.add}
        </Button>
      </div>
      <p className="text-muted-foreground">
        {snapshot.pinnedId ? copy.pinHint : snapshot.temporary ? copy.temporaryHint : copy.order}
      </p>
      {(snapshot.pinnedId || snapshot.temporary) && (
        <Button variant="outline" size="xs" disabled={controlsLocked} onClick={resume}>
          {copy.auto}
        </Button>
      )}
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        onDragEnd={({ active, over }) =>
          over && move(ids.indexOf(String(active.id)), ids.indexOf(String(over.id)))
        }
      >
        <SortableContext items={ids} strategy={verticalListSortingStrategy}>
          <div className="min-w-0 divide-y divide-border/60">
            {snapshot.routes.map((row, index) => (
              <ServerRouteRow
                key={row.id}
                row={row}
                index={index}
                snapshot={snapshot}
                disabled={controlsLocked}
                move={(to) => move(index, to)}
                test={() => void execute({ kind: 'testRoute', id: row.id })}
                connect={() => void execute({ kind: 'connectVia', id: row.id })}
                pin={() => edit({ kind: 'pin', id: snapshot.pinnedId === row.id ? null : row.id })}
                edit={() =>
                  begin({
                    kind: 'save',
                    id: row.id,
                    address: row.address.endsWith('/…') ? '' : row.address
                  })
                }
                remove={() => begin({ kind: 'remove', id: row.id, address: row.address })}
              />
            ))}
          </div>
        </SortableContext>
      </DndContext>
      {snapshot.hasHidden && !editor && (
        <Button size="xs" variant="ghost" disabled={busy} onClick={() => edit({ kind: 'restore' })}>
          {copy.restore}
        </Button>
      )}
      {editor && (
        <form
          className="space-y-2 rounded-md border border-border bg-background p-2"
          onSubmit={(event) => {
            event.preventDefault()
            event.stopPropagation()
            if (!busy) {
              edit(
                editor.kind === 'remove'
                  ? { kind: 'remove', id: editor.id }
                  : { ...editor, allowInsecure: problem === 'insecure' }
              )
            }
          }}
        >
          {editor.kind === 'remove' ? (
            <div className="space-y-1">
              <p>{copy.removeHint}</p>
              {(editor.id === snapshot.activeId || editor.id === snapshot.pinnedId) && (
                <p>{copy.replaceHint}</p>
              )}
              <p className="break-all font-mono">{editor.address}</p>
            </div>
          ) : (
            <label className="block space-y-1">
              <span>{editor.id ? copy.edit : copy.add}</span>
              <Input
                variant="code"
                value={editor.address}
                autoCapitalize="none"
                spellCheck={false}
                placeholder={copy.placeholder}
                disabled={busy}
                onChange={(event) => begin({ ...editor, address: event.target.value })}
              />
            </label>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              type="button"
              size="xs"
              variant="ghost"
              disabled={busy}
              onClick={() => begin(null)}
            >
              {copy.cancel}
            </Button>
            <Button
              type="submit"
              size="xs"
              disabled={busy || !editor.address.trim()}
              variant={editor.kind === 'remove' ? 'destructive' : 'default'}
            >
              {editor.kind === 'remove'
                ? copy.remove
                : problem === 'insecure'
                  ? copy.allow
                  : copy.save}
            </Button>
          </div>
        </form>
      )}
      {notice && (
        <p role="status" className="text-muted-foreground">
          {copy[notice]}
        </p>
      )}
      {problem && (
        <p role="alert" className="text-destructive">
          {copy[problem]}
        </p>
      )}
    </section>
  )
}
