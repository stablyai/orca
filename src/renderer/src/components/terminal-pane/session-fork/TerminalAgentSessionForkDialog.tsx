import { ChevronRight, GitFork } from 'lucide-react'
import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react'
import { toast } from 'sonner'
import { useAppStore } from '@/store/index'
import { useShallow } from '@/store/shallow'
import { resolveOwner } from '@/lib/workspace/ownership/resolve-owner'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { CreateFromPicker } from '@/components/repo/CreateFromPicker'
import { useTranslate } from '@/i18n/use-translate'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { tuiAgentDisplayName } from '../../../../../shared/agent-launch/catalog/tui-agent-display-names'
import { slugifyForWorkspaceName } from '../../../../../shared/workspace/naming/workspace-name'
import {
  copyAgentSessionForkContext,
  type PreparedAgentSessionFork
} from './terminal-agent-session-fork'
import { createWorkspaceAgentFork, type WorkspaceAgentForkPhase } from './workspace-agent-fork'
import { useWorkspaceForkCarryDecision } from './use-workspace-fork-carry-decision'
import { WorkspaceForkCarryFailureDialog } from './WorkspaceForkCarryFailureDialog'
import { resolveWorkspaceForkSource, type WorkspaceForkSource } from './workspace-fork-source'
import { readWorkspaceForkStatus, workspaceForkHostSupportsCarry } from './workspace-fork-git'
import {
  workspaceForkSessions,
  workspaceLiveForkRows,
  workspaceSleepingForkRows
} from './workspace-fork-sessions'

type ForkDialogProps = {
  source: WorkspaceForkSource
  fork?: PreparedAgentSessionFork
  onClose: () => void
}

const NO_AGENT = 'none'
const TERMINAL_CONTEXT = 'transcript'

function readForkSource(source: WorkspaceForkSource) {
  return resolveWorkspaceForkSource(useAppStore.getState(), source)
}

function readForkSessions(
  ...args: Parameters<typeof workspaceForkSessions> extends [unknown, ...infer Rest] ? Rest : never
) {
  return workspaceForkSessions(useAppStore.getState(), ...args)
}

export function TerminalAgentSessionForkDialog({
  open,
  fork,
  onOpenChange
}: {
  open: boolean
  fork: PreparedAgentSessionFork | null
  onOpenChange: (open: boolean) => void
}): React.JSX.Element | null {
  return open && fork ? (
    <WorkspaceAgentForkDialog
      source={{ worktreeId: fork.worktreeId }}
      fork={fork}
      onClose={() => onOpenChange(false)}
    />
  ) : null
}

export function WorkspaceAgentForkDialog({ source, fork, onClose }: ForkDialogProps) {
  const t = useTranslate()
  const id = useId()
  const resolved = useAppStore(
    (state) => resolveWorkspaceForkSource(state, source)?.worktree ?? null
  )
  const { worktreeId, hostId } = source
  const sshRouteUnavailable = useAppStore((state) => {
    const owner = resolveOwner(state, { workspaceId: worktreeId, hostId })
    return owner.kind === 'resolved' && owner.owner.at !== 'local'
  })
  const paneKey = fork?.paneKey
  const initialSource = useMemo(() => readForkSource({ worktreeId, hostId }), [worktreeId, hostId])
  const [name, setName] = useState(() =>
    resolved ? slugifyForWorkspaceName(`${resolved.displayName}-fork`) : ''
  )
  const [asChild, setAsChild] = useState(true)
  const [carry, setCarry] = useState(false)
  const [base, setBase] = useState<string>()
  const [selected, setSelected] = useState<string>()
  const [phase, setPhase] = useState<WorkspaceAgentForkPhase | null>(null)
  const [error, setError] = useState<string>()
  const [snapshot, setSnapshot] = useState<{ changes: number; supported: boolean }>()
  const { carryFailure, ask, decide } = useWorkspaceForkCarryDecision()
  const phaseLock = useRef(false)
  const mounted = useRef(false)
  const live = useAppStore(useShallow((state) => workspaceLiveForkRows(state, worktreeId)))
  const sleeping = useAppStore(useShallow((state) => workspaceSleepingForkRows(state, worktreeId)))
  const sessions = useMemo(
    () =>
      initialSource
        ? readForkSessions(worktreeId, initialSource.hostId, paneKey, {
            live,
            sleeping
          })
        : [],
    [initialSource, worktreeId, paneKey, live, sleeping]
  )
  const sessionValue =
    selected ??
    (fork ? (sessions[0]?.key ?? (fork.prompt ? TERMINAL_CONTEXT : NO_AGENT)) : NO_AGENT)
  const hasChanges = (snapshot?.changes ?? 0) > 0
  const canCarry = hasChanges && snapshot?.supported === true && base === undefined
  const busy = phase !== null
  const repoMap = useMemo(
    () => (initialSource ? new Map([[initialSource.repo.id, initialSource.repo]]) : new Map()),
    [initialSource]
  )

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  useEffect(() => {
    if (!initialSource) {
      return
    }
    const controller = new AbortController()
    void Promise.all([
      readWorkspaceForkStatus(initialSource, controller.signal),
      workspaceForkHostSupportsCarry(initialSource)
    ])
      .then(([status, supported]) => {
        if (!controller.signal.aborted) {
          setSnapshot({ changes: status.statusLength ?? status.entries.length, supported })
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setError(
            t(
              'components.agentSessionFork.statusUnavailable',
              'Could not read the source branch and commit.'
            )
          )
        }
      })
    return () => controller.abort()
  }, [initialSource, t])

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault()
    if (phaseLock.current || !resolved || !name.trim()) {
      return
    }
    phaseLock.current = true
    setError(undefined)
    const conversation =
      sessionValue === NO_AGENT
        ? { kind: 'none' as const }
        : sessionValue === TERMINAL_CONTEXT && fork
          ? { kind: 'transcript' as const, fork }
          : { kind: 'session' as const, key: sessionValue, paneKey: fork?.paneKey }
    void createWorkspaceAgentFork(
      source,
      {
        name: name.trim(),
        asChild,
        carry: carry && canCarry,
        base,
        conversation,
        launchSource: fork ? 'terminal_context_menu' : 'sidebar'
      },
      { onPhase: setPhase, onCarryFailure: ask }
    )
      .then((childId) => {
        if (childId || mounted.current) {
          onClose()
        }
      })
      .catch((failure: unknown) => {
        const message = readIpcErrorDetail(failure) ?? String(failure)
        if (mounted.current) {
          setError(message)
        } else {
          toast.error(message)
        }
      })
      .finally(() => {
        phaseLock.current = false
        setPhase(null)
      })
  }

  const phaseLabel =
    phase === 'preparing'
      ? t('components.agentSessionFork.preparing', 'Checking source…')
      : phase === 'creating'
        ? t('components.agentSessionFork.creating', 'Creating workspace…')
        : phase === 'copying'
          ? t('components.agentSessionFork.copying', 'Copying changes…')
          : phase === 'starting'
            ? t('components.agentSessionFork.starting', 'Opening workspace…')
            : t('components.agentSessionFork.create', 'Create fork')

  if (carryFailure) {
    return <WorkspaceForkCarryFailureDialog failure={carryFailure} onDecide={decide} />
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !phaseLock.current && onClose()}>
      <DialogContent scrollable>
        <DialogHeader>
          <DialogTitle>{t('components.agentSessionFork.title', 'Fork Agent Session')}</DialogTitle>
          <DialogDescription>
            {resolved
              ? t('components.agentSessionFork.description', 'Create a workspace from {{name}}.', {
                  name: resolved.displayName
                })
              : sshRouteUnavailable
                ? t(
                    'components.agentSessionFork.sshRouteUnavailable',
                    'This SSH target needs an Orca host connection to fork a workspace.'
                  )
                : t(
                    'components.agentSessionFork.sourceUnavailable',
                    'This workspace is no longer available to fork.'
                  )}
          </DialogDescription>
        </DialogHeader>
        <form className="grid gap-4" onSubmit={submit}>
          {resolved && initialSource ? (
            <>
              <div className="grid gap-2">
                <Label htmlFor={`${id}-name`}>
                  {t('components.agentSessionFork.name', 'Workspace name')}
                </Label>
                <Input
                  id={`${id}-name`}
                  value={name}
                  disabled={busy}
                  onChange={(event) => setName(event.currentTarget.value)}
                />
              </div>
              {sessions.length > 0 || fork?.prompt ? (
                <div className="grid gap-2">
                  <Label htmlFor={`${id}-conversation`}>
                    {t('components.agentSessionFork.conversation', 'Conversation')}
                  </Label>
                  <Select value={sessionValue} onValueChange={setSelected} disabled={busy}>
                    <SelectTrigger id={`${id}-conversation`} className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NO_AGENT}>
                        {t('components.agentSessionFork.noAgent', 'Workspace only')}
                      </SelectItem>
                      {fork?.prompt ? (
                        <SelectItem value={TERMINAL_CONTEXT}>
                          {t(
                            'components.agentSessionFork.transcript',
                            'Terminal context as a draft'
                          )}
                        </SelectItem>
                      ) : null}
                      {sessions.map((item) => (
                        <SelectItem key={item.key} value={item.key}>
                          {tuiAgentDisplayName(item.session.agent)}
                          {item.label
                            ? ` · ${item.label}`
                            : ` · ${item.session.sessionId.slice(0, 8)}`}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              ) : null}
              <div className="flex items-center gap-2">
                <Checkbox
                  id={`${id}-child`}
                  checked={asChild}
                  onCheckedChange={(checked) => setAsChild(checked === true)}
                  disabled={busy}
                />
                <Label htmlFor={`${id}-child`}>
                  {t('components.agentSessionFork.asChild', 'Nest under the source workspace')}
                </Label>
              </div>
              {hasChanges ? (
                <div className="grid gap-1.5">
                  <div className="flex items-center gap-2">
                    <Checkbox
                      id={`${id}-carry`}
                      checked={carry && canCarry}
                      onCheckedChange={(checked) => setCarry(checked === true)}
                      disabled={busy || !canCarry}
                    />
                    <Label htmlFor={`${id}-carry`}>
                      {t('components.agentSessionFork.carry', 'Copy uncommitted changes')}
                    </Label>
                  </div>
                  {!canCarry ? (
                    <p className="text-xs text-muted-foreground">
                      {base !== undefined
                        ? t(
                            'components.agentSessionFork.carryNeedsBase',
                            'Copying changes requires the source commit.'
                          )
                        : t(
                            'components.agentSessionFork.carryNeedsHost',
                            'Copying changes requires a compatible workspace host.'
                          )}
                    </p>
                  ) : null}
                </div>
              ) : null}
              <Collapsible>
                <CollapsibleTrigger asChild>
                  <Button type="button" variant="ghost" className="group w-fit" disabled={busy}>
                    <ChevronRight className="size-4 group-data-[state=open]:rotate-90" />
                    {t('components.agentSessionFork.advanced', 'Advanced')}
                  </Button>
                </CollapsibleTrigger>
                <CollapsibleContent>
                  <div className="grid gap-2 pt-2">
                    <Label htmlFor={`${id}-base`}>
                      {t('components.agentSessionFork.base', 'Start from')}
                    </Label>
                    <Select
                      value={base === undefined ? 'source' : 'other'}
                      onValueChange={(value) => setBase(value === 'source' ? undefined : '')}
                      disabled={busy}
                    >
                      <SelectTrigger id={`${id}-base`} className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="source">
                          {t('components.agentSessionFork.sourceCommit', 'Source workspace commit')}
                        </SelectItem>
                        <SelectItem value="other">
                          {t('components.agentSessionFork.otherBase', 'Another branch')}
                        </SelectItem>
                      </SelectContent>
                    </Select>
                    {base !== undefined ? (
                      <CreateFromPicker
                        repoId={initialSource.repo.id}
                        repoMap={repoMap}
                        worktrees={[resolved]}
                        value={base}
                        readOnly={busy}
                        onValueChange={setBase}
                      />
                    ) : null}
                  </div>
                </CollapsibleContent>
              </Collapsible>
            </>
          ) : null}
          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}
          <DialogFooter>
            {fork?.prompt ? (
              <Button
                type="button"
                variant="ghost"
                disabled={busy}
                onClick={() =>
                  void copyAgentSessionForkContext(fork).then((copied) => copied && onClose())
                }
              >
                {t('components.agentSessionFork.copyContext', 'Copy context')}
              </Button>
            ) : null}
            <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>
              {t('components.agentSessionFork.cancel', 'Cancel')}
            </Button>
            {resolved ? (
              <Button type="submit" disabled={busy || !name.trim()}>
                <GitFork className="size-4" />
                {phaseLabel}
              </Button>
            ) : null}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
