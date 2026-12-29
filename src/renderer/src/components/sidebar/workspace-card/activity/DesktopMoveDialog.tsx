import { useEffect, useState, useRef } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogHeader,
  DialogDescription,
  DialogFooter
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  DESKTOP_GROUP_NAME_LIMIT,
  normalizeDesktopGroupName,
  type Move,
  type Layout
} from './desktop-layout'
import {
  branchKeys,
  copyBranch,
  forkLocalChat,
  inspectBranch,
  type ForkPoint
} from './desktop-move'
import type { DesktopTree } from './desktop-tree'
import { toast } from 'sonner'

export function DesktopMoveDialog({
  move,
  workspace,
  tree,
  layout,
  save,
  close,
  assign
}: {
  move: Move
  workspace: string
  tree: DesktopTree
  layout: Layout
  save: (layout: Layout) => boolean | undefined
  close: () => void
  assign: (name?: string) => void
}) {
  const t = useTranslate()
  const project = move.kind === 'project'
  const [keys] = useState(() => branchKeys(tree, move.key))
  const [points, setPoints] = useState<ForkPoint[]>()
  const [name, setName] = useState(() => normalizeDesktopGroupName(move.name ?? move.suggestion))
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [inspectionFailed, setInspectionFailed] = useState(false)
  const [inspectionAttempt, setInspectionAttempt] = useState(0)
  const active = useRef(false)
  useEffect(() => {
    if (!project) {
      return
    }
    let aborted = false
    void inspectBranch(workspace, keys).then(
      (result) => {
        if (aborted) {
          return
        }
        setPoints(result)
        setName((previous) => previous || normalizeDesktopGroupName(result[0].title))
      },
      () => {
        if (!aborted) {
          setInspectionFailed(true)
        }
      }
    )
    return () => {
      aborted = true
    }
  }, [keys, workspace, project, inspectionAttempt])
  const value = normalizeDesktopGroupName(name)
  const unavailable = points?.some((p) => !p.throughItemId)
  const duplicate =
    !move.name &&
    [...layout.items.values()].some((item) => normalizeDesktopGroupName(item[move.kind]) === value)
  async function submit() {
    if (!value || duplicate || active.current) {
      return
    }
    if (!project) {
      assign(value)
      return
    }
    if (!points || unavailable || failed) {
      return
    }
    active.current = true
    setBusy(true)
    const saved = await copyBranch(
      layout,
      value,
      points,
      () => inspectBranch(workspace, keys),
      (source) => forkLocalChat(workspace, source)
    )
      .then(save)
      .catch(() => false)
    setBusy(false)
    active.current = false
    if (saved) {
      close()
    } else {
      setFailed(true)
      toast.error(
        t(
          'sidebar.desktopTree.partial',
          'Originals were kept. Check for partial copies before retrying.'
        )
      )
    }
  }
  const title = project
    ? move.name
      ? t('sidebar.desktopTree.moveExisting', 'Move to project')
      : t('sidebar.desktopTree.start', 'Start a project with this session')
    : t('sidebar.desktopTree.newSection', 'New section')
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) {
          close()
        }
      }}
    >
      <DialogContent className="sm:max-w-lg" showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {project
              ? t(
                  'sidebar.desktopTree.scope',
                  'Each session will be copied into this chat project as a separate thread. Originals will be archived in this sidebar view. The working folder stays the same.'
                )
              : t(
                  'sidebar.desktopTree.sectionInfo',
                  'A nested session moves with its children and detaches from its parent in this view.'
                )}
          </DialogDescription>
        </DialogHeader>
        <label className="grid gap-2 text-sm font-medium">
          {project
            ? t('sidebar.desktopTree.projectName', 'Project name')
            : t('sidebar.desktopTree.sectionName', 'Section name')}
          <Input
            maxLength={DESKTOP_GROUP_NAME_LIMIT}
            readOnly={Boolean(move.name) || busy}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        {points && points.length > 1 && (
          <div className="text-sm">
            {t('sidebar.desktopTree.nested', 'Nested sessions')} ({points.length - 1})
            <ul className="mt-1 max-h-40 list-disc scrollbar-sleek overflow-auto ps-5 text-muted-foreground">
              {points.slice(1).map((point) => (
                <li key={point.sessionId}>{point.title || point.sessionId}</li>
              ))}
            </ul>
          </div>
        )}
        {project && !points && !inspectionFailed && (
          <p role="status">{t('sidebar.desktopTree.inspect', 'Checking sessions...')}</p>
        )}
        {duplicate && (
          <p role="alert">{t('sidebar.desktopTree.duplicate', 'This name is already in use.')}</p>
        )}
        {(unavailable || failed || inspectionFailed) && (
          <p role="alert" className="text-sm text-destructive">
            {t(
              'sidebar.desktopTree.unavailable',
              'Could not copy all sessions. Check that each chat is idle and has a completed response.'
            )}
          </p>
        )}
        <DialogFooter>
          {(unavailable || inspectionFailed) && !failed && (
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => {
                setPoints(undefined)
                setInspectionFailed(false)
                setInspectionAttempt((attempt) => attempt + 1)
              }}
            >
              {t('sidebar.desktopTree.recheck', 'Recheck sessions')}
            </Button>
          )}
          <Button variant="ghost" disabled={busy} onClick={close}>
            {t('common.cancel', 'Cancel')}
          </Button>
          <Button
            disabled={
              !value || busy || duplicate || (project && (!points || unavailable || failed))
            }
            onClick={() => void submit()}
          >
            {busy
              ? t('sidebar.desktopTree.copying', 'Copying...')
              : project
                ? move.name
                  ? t('sidebar.desktopTree.move', 'Move')
                  : t('sidebar.desktopTree.startProject', 'Start project')
                : t('sidebar.desktopTree.createSection', 'Create section')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
